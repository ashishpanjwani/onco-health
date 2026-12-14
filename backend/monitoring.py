"""Candidate pipeline and trial monitoring.

Screening a trial (by hand or automatically) flags likely and potentially eligible patients as
candidates. Watched trials are re-checked whenever patients are added or updated, and once a day
(POST /api/monitor/run, called by a scheduled GitHub Action): the trial record is refreshed, closed
trials and changed criteria are announced, newly opened trials for the patients' cancer types are
announced, and only new or changed patients cost a Claude call.
"""

import asyncio
import logging
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from agents.llm import LLMError
from agents.screening import cancer_key, criteria_hash, fetch_trial, screen_patients, split_patients
from agents.trials_fetcher import fetch_new_trials
from database import AsyncSessionLocal
from models import Alert, Candidate, KnownTrial, Patient, ScreeningRun, WatchedTrial

log = logging.getLogger(__name__)

FLAG_VERDICTS = ("Likely Eligible", "Potentially Eligible")
OPEN_STATUSES = ("Recruiting", "Not Yet Recruiting", "Enrolling By Invitation")
ORIGIN_LABELS = {"screening": "Trial Screening", "monitor": "automatic screening", "patient_match": "Matching Trials"}
TRIAL_KEYS = ("trial_id", "title", "phase", "status", "cancer_type", "intervention",
              "us_sites", "india_sites", "total_sites", "url")
MAX_NEW_TRIAL_ALERTS = 5  # per cancer type per run
NEW_TRIAL_LOOKBACK_DAYS = 7  # announce trials first posted this recently (covers missed daily runs)
CANCER_QUERY = {"lung": "lung cancer", "breast": "breast cancer", "colorectal": "colorectal cancer"}


def now() -> datetime:
    return datetime.now(timezone.utc)


def trial_info(trial: dict) -> dict:
    return {k: trial.get(k) for k in TRIAL_KEYS}


async def all_patients(db: AsyncSession) -> list[dict]:
    rows = (await db.execute(select(Patient).order_by(Patient.created_at.desc()))).scalars().all()
    return [{"id": str(p.id), "label": p.label, "display_name": p.display_name, "source": p.source,
             "document": p.document, "extraction": p.extraction} for p in rows]


async def latest_run(db: AsyncSession, trial_id: str) -> ScreeningRun | None:
    return (await db.execute(
        select(ScreeningRun).where(ScreeningRun.trial_id == trial_id).order_by(ScreeningRun.created_at.desc()).limit(1)
    )).scalar_one_or_none()


# ── Candidates ─────────────────────────────────────────────────────────────────

def history_entry(status: str, note: str | None) -> dict:
    return {"status": status, "note": note, "at": now().isoformat()}


async def flag_candidates(db: AsyncSession, trial: dict, rows: list[dict], origin: str) -> list[Candidate]:
    """Add likely / potentially eligible patients to the pipeline as New (patients already in it are left alone)."""
    rows = [r for r in rows if r.get("eligibility_verdict") in FLAG_VERDICTS]
    if not rows:
        return []
    existing = set((await db.execute(
        select(Candidate.patient_id).where(Candidate.trial_id == trial["trial_id"])
    )).scalars().all())
    added = []
    for r in rows:
        if any(str(e) == r["patient_id"] for e in existing):
            continue
        c = Candidate(
            trial_id=trial["trial_id"], patient_id=uuid.UUID(r["patient_id"]), trial=trial_info(trial), status="new",
            verdict=r["eligibility_verdict"], match_score=r.get("match_score"), origin=origin,
            history=[history_entry("new", f"Flagged by {ORIGIN_LABELS[origin]}: {r['eligibility_verdict'].lower()}")],
        )
        db.add(c)
        added.append(c)
    return added


# ── Screening a trial ──────────────────────────────────────────────────────────

async def screen_trial(db: AsyncSession, trial: dict, origin: str) -> tuple[ScreeningRun | None, list[Candidate], bool]:
    """Screen new and changed patients against a trial and save the combined result.

    Returns (run, newly flagged candidates, changed). When nothing changed since the last run, no Claude call is made
    and the previous run is returned with changed=False."""
    previous = await latest_run(db, trial["trial_id"])
    patients = await all_patients(db)
    prev = {"results": previous.results, "stats": previous.stats} if previous else None
    outcome = await screen_patients(trial, patients, prev)
    stats = outcome["stats"]
    if stats["failed"] and not stats["newly_checked"]:  # every check failed (e.g. the API is unavailable)
        errors = [r["error"] for r in outcome["results"] if r.get("error")]
        raise LLMError(errors[0] if errors else "Screening failed")

    same_patients = previous is not None and (
        {r["patient_id"] for r in previous.results} == {p["id"] for p in patients}
    )
    if previous and stats["newly_checked"] == 0 and stats["failed"] == 0 and same_patients:
        return previous, [], False

    stats["trigger"] = origin
    run = ScreeningRun(trial_id=trial["trial_id"], trial=trial_info(trial), results=outcome["results"], stats=stats)
    db.add(run)
    new_rows = [r for r in outcome["results"] if r["patient_id"] in set(outcome["newly_checked"])]
    added = await flag_candidates(db, trial, new_rows, origin)
    await db.commit()
    await db.refresh(run)
    return run, added, True


# ── Alerts ─────────────────────────────────────────────────────────────────────

async def alert(db: AsyncSession, kind: str, title: str, detail: str | None = None, trial_id: str | None = None,
                once_while_unread: bool = False):
    if once_while_unread:
        dup = (await db.execute(select(Alert.id).where(
            Alert.kind == kind, Alert.trial_id == trial_id, Alert.read_at.is_(None)
        ).limit(1))).scalar_one_or_none()
        if dup:
            return
    db.add(Alert(kind=kind, title=title, detail=detail, trial_id=trial_id))


def _names(db_rows: list[Candidate], patients: dict[str, dict]) -> str:
    names = [patients.get(str(c.patient_id), {}).get("display_name") or patients.get(str(c.patient_id), {}).get("label", "?")
             for c in db_rows]
    return ", ".join(names[:4]) + (f" and {len(names) - 4} more" if len(names) > 4 else "")


# ── Monitoring ─────────────────────────────────────────────────────────────────

_lock = asyncio.Lock()
status: dict = {"running": False, "last_started": None, "last_finished": None, "last_summary": None}


async def _check_watched(db: AsyncSession, w: WatchedTrial, refresh: bool, summary: dict):
    trial_id = w.trial_id
    trial = w.trial
    if refresh:
        try:
            fresh = await fetch_trial(w.trial_id)
        except LookupError:
            w.active = False
            await alert(db, "trial_closed", f"{w.trial_id} is no longer on ClinicalTrials.gov",
                        "Monitoring stopped for this trial.", w.trial_id)
            summary["closed"] += 1
            return
        except Exception as e:  # registry unreachable: screen against the stored copy
            log.warning("could not refresh %s: %s", w.trial_id, e)
            fresh = None
        if fresh:
            if fresh.get("status") not in OPEN_STATUSES:
                w.active = False
                w.trial = fresh
                await alert(db, "trial_closed", f"{w.trial_id} is no longer recruiting ({fresh.get('status')})",
                            f"{fresh.get('title')}. Monitoring stopped; candidates already in the pipeline are kept.",
                            w.trial_id)
                summary["closed"] += 1
                return
            if criteria_hash(fresh) != criteria_hash(w.trial):
                await alert(db, "criteria_changed", f"{w.trial_id} changed its eligibility criteria",
                            "Every relevant patient is being screened again against the new criteria.", w.trial_id)
                summary["criteria_changed"] += 1
            w.trial = fresh
            trial = fresh
    await db.commit()  # keep the refreshed record and its alerts even if screening fails below

    try:
        _, added, changed = await screen_trial(db, trial, origin="monitor")
        w.last_error = None
        summary["screened"] += changed
        if added:
            patients = {p["id"]: p for p in await all_patients(db)}
            n = len(added)
            await alert(db, "new_candidates",
                        f"{n} new candidate{'s' if n > 1 else ''} for {w.trial_id}",
                        f"{_names(added, patients)}. {trial.get('title')}", w.trial_id)
            summary["new_candidates"] += n
    except LLMError as e:
        await db.rollback()
        await db.refresh(w)  # rollback expires loaded objects; reload before touching them again
        w.last_error = str(e)
        await alert(db, "monitor_failed", f"Automatic screening failed for {trial_id}", str(e), trial_id,
                    once_while_unread=True)
        summary["failed"] += 1
    w.last_checked_at = now()
    await db.commit()


def pick_new_trials(found: dict[str, list[dict]], known: set[str], patients: list[dict]) -> list[tuple[dict, int]]:
    """Which newly posted trials to announce: not announced before, and relevant to at least one patient
    (cancer type, age, sex). A trial found under several cancer types is announced once.
    Returns [(trial, number of patients it could apply to)], at most MAX_NEW_TRIAL_ALERTS per cancer type."""
    picked, seen = [], set(known)
    for _, trials in found.items():
        n = 0
        for t in trials:
            if t["trial_id"] in seen or n >= MAX_NEW_TRIAL_ALERTS:
                continue
            seen.add(t["trial_id"])
            fits = len(split_patients(t, patients)[0])
            if fits:
                picked.append((t, fits))
                n += 1
    return picked


async def _discover_new_trials(db: AsyncSession, summary: dict):
    """Announce treatment trials first posted in the last week for the cancer types among the patients."""
    patients = await all_patients(db)
    keys = {cancer_key((p["extraction"] or {}).get("diagnosis", {}).get("primary_cancer_type", "")) for p in patients}
    since = (now() - timedelta(days=NEW_TRIAL_LOOKBACK_DAYS)).date().isoformat()
    found: dict[str, list[dict]] = {}
    for key in sorted(k for k in keys if k):
        try:
            found[key] = await fetch_new_trials(CANCER_QUERY[key], since)
        except Exception as e:
            log.warning("new-trial check failed for %s: %s", key, e)
    known = set((await db.execute(select(KnownTrial.trial_id))).scalars().all())

    for t, fits in pick_new_trials(found, known, patients):
        key = next(k for k, ts in found.items() if any(x["trial_id"] == t["trial_id"] for x in ts))
        db.add(KnownTrial(trial_id=t["trial_id"], cancer=key))
        sites = " and ".join(x for x in (f"{t['us_sites']} US" if t.get("us_sites") else "",
                                          f"{t['india_sites']} India" if t.get("india_sites") else "") if x)
        await alert(db, "new_trial", f"New trial open: {t['trial_id']} ({t.get('phase')})",
                    f"{t.get('title')}. First posted {t.get('first_posted')}"
                    f"{f'; sites: {sites}' if sites else ''}. Could apply to {fits} of your patients (by cancer type, age and sex).",
                    t["trial_id"])
        summary["new_trials"] += 1
    await db.commit()


async def run_monitor(full: bool = False):
    """full: the daily check (refresh trial records, announce new trials). Otherwise only screen new/changed patients."""
    async with _lock:
        status.update(running=True, last_started=now().isoformat())
        summary = {"full": full, "watched": 0, "screened": 0, "new_candidates": 0, "criteria_changed": 0,
                   "closed": 0, "failed": 0, "new_trials": 0}
        try:
            async with AsyncSessionLocal() as db:
                watched = (await db.execute(select(WatchedTrial).where(WatchedTrial.active.is_(True)))).scalars().all()
                summary["watched"] = len(watched)
                for w in watched:
                    await _check_watched(db, w, full, summary)
                if full:
                    await _discover_new_trials(db, summary)
        except Exception as e:
            log.exception("monitor run failed")
            summary["error"] = str(e)
        finally:
            status.update(running=False, last_finished=now().isoformat(), last_summary=summary)
        return summary
