"""Trial-matching benchmark: OncoAgent's matcher against expert judgments (TREC Clinical Trials).

For each cancer patient (topic) we take a fixed sample of trials that medical experts judged as
eligible (2), excluded (1) or not relevant (0), run the real matcher on every pair (criteria split +
criterion-by-criterion check), and measure:

  Ranking   - does OncoAgent put the eligible trials first? NDCG@5 and P@5 per patient, compared with
              a keyword-search baseline (BM25, no AI) and with random order.
  Verdicts  - of the trials experts judged eligible, how many OncoAgent kept (Likely / Potentially
              Eligible); of the trials experts judged excluded or not relevant, how many it ruled out.
  Trust     - share of evidence quotes found verbatim in the patient text.
  Cost      - tokens and dollars for the run.
"""

import asyncio
import math
import random
import re
import time
from collections import Counter
from typing import Awaitable, Callable

from agents.criteria_parser import get_criteria
from agents.llm import MODEL, LLMError, Usage
from agents.trial_matcher import VERDICT_RANK, build_match, judge

K = 5
CONCURRENCY = 8
LABEL_NAMES = {2: "eligible", 1: "excluded", 0: "not_relevant"}
VERDICTS = ["Likely Eligible", "Potentially Eligible", "Likely Ineligible"]
PRICES = {MODEL: (0.10, 0.50)}  # $ per million input / output tokens (Haiku 5.5, prompts under 100K tokens)
PROFILE = "See the patient record above (a clinician-written case description)."

Progress = Callable[[dict], Awaitable[None]]


# ── Ranking metrics ────────────────────────────────────────────────────────────

def dcg(labels: list[int], k: int) -> float:
    return sum((2 ** g - 1) / math.log2(i + 2) for i, g in enumerate(labels[:k]))


def ndcg(ranked_labels: list[int], k: int = K) -> float:
    ideal = dcg(sorted(ranked_labels, reverse=True), k)
    return dcg(ranked_labels, k) / ideal if ideal else 0.0


def precision(ranked_labels: list[int], k: int = K) -> float:
    """Share of the top k that experts judged eligible."""
    return sum(1 for g in ranked_labels[:k] if g == 2) / k


def random_expectation(labels: list[int], k: int = K, rounds: int = 2000, seed: int = 0) -> tuple[float, float]:
    rng = random.Random(seed)
    n = p = 0.0
    for _ in range(rounds):
        order = labels[:]
        rng.shuffle(order)
        n += ndcg(order, k)
        p += precision(order, k)
    return n / rounds, p / rounds


# ── Keyword baseline (BM25, no AI) ─────────────────────────────────────────────

TOKEN = re.compile(r"[a-z0-9]+")
STOP = set("a an and are as at be by for from has have in is it its of on or that the to was were with this "
           "patient patients year old history who not no".split())


def tokens(text: str) -> list[str]:
    return [t for t in TOKEN.findall(text.lower()) if t not in STOP and len(t) > 1]


def bm25(query: str, docs: dict[str, str], k1: float = 1.2, b: float = 0.75) -> dict[str, float]:
    toks = {d: tokens(t) for d, t in docs.items()}
    n = len(toks)
    avg = sum(len(t) for t in toks.values()) / max(n, 1)
    df = Counter(w for t in toks.values() for w in set(t))
    q = set(tokens(query))
    scores = {}
    for d, t in toks.items():
        tf = Counter(t)
        s = 0.0
        for w in q:
            if tf[w]:
                idf = math.log(1 + (n - df[w] + 0.5) / (df[w] + 0.5))
                s += idf * tf[w] * (k1 + 1) / (tf[w] + k1 * (1 - b + b * len(t) / avg))
        scores[d] = s
    return scores


def trial_text(t: dict) -> str:
    return " ".join(filter(None, [t.get("title"), t.get("cancer_type"), t.get("intervention"), t.get("eligibility_criteria")]))


# ── Run ────────────────────────────────────────────────────────────────────────

def cost(usage: Usage) -> float:
    total = 0.0
    for model, u in usage.to_dict().items():
        pin, pout = PRICES.get(model, (0.0, 0.0))
        total += u["input_tokens"] / 1e6 * pin + u["output_tokens"] / 1e6 * pout
    return round(total, 4)


async def run_benchmark(dataset: dict, progress: Progress | None = None) -> dict:
    started = time.monotonic()
    usage = Usage()
    sem = asyncio.Semaphore(CONCURRENCY)
    trials = dataset["trials"]
    topics = [t for t in dataset["topics"] if t["candidates"]]
    pairs = [(t, c) for t in topics for c in t["candidates"]]

    async def report(phase: str, done: int, total: int):
        if progress:
            await progress({"phase": phase, "done": done, "total": total})

    # 1. Split every trial's eligibility text into criteria (cached across runs, like the live app).
    await report("Reading each trial's eligibility criteria", 0, len(pairs))
    needed = [trials[i] for i in sorted({c["trial_id"] for _, c in pairs})]
    criteria_by_trial, cache_hits = await get_criteria(needed, usage, sem)

    # 2. Check every patient-trial pair, criterion by criterion.
    done = 0

    async def check(topic: dict, cand: dict) -> dict:
        nonlocal done
        trial, crit = trials[cand["trial_id"]], criteria_by_trial.get(cand["trial_id"])
        row = {"topic_id": topic["topic_id"], "trial_id": cand["trial_id"], "label": cand["label"], "title": trial["title"]}
        try:
            if not crit:
                raise LLMError("criteria could not be read")
            async with sem:
                judged = await judge(trial, crit, topic["text"], PROFILE, usage)
            m = build_match(trial, crit, judged, topic["text"])
            quotes = [c for c in m["criteria"] if c["status"] != "unknown"]
            row |= {
                "verdict": m["eligibility_verdict"], "score": m["match_score"], "counts": m["counts"],
                "rationale": m["match_rationale"], "quotes": len(quotes),
                "verified": sum(1 for c in quotes if c["evidence_verified"]),
            }
        except LLMError as e:
            row["error"] = str(e)
        done += 1
        await report("Checking each patient against each trial", done, len(pairs))
        return row

    rows = await asyncio.gather(*[check(t, c) for t, c in pairs])

    # 3. Metrics.
    per_topic = []
    for t in topics:
        mine = [r for r in rows if r["topic_id"] == t["topic_id"] and "verdict" in r]
        if len(mine) < 2:
            continue
        labels = {r["trial_id"]: r["label"] for r in mine}
        ours = [r["label"] for r in sorted(mine, key=lambda r: (VERDICT_RANK[r["verdict"]], -r["score"]))]
        kw = bm25(t["text"], {r["trial_id"]: trial_text(trials[r["trial_id"]]) for r in mine})
        keyword = [labels[i] for i in sorted(kw, key=lambda i: -kw[i])]
        rand_ndcg, rand_p = random_expectation(list(labels.values()))
        per_topic.append({
            "topic_id": t["topic_id"], "text": t["text"], "pairs": len(mine),
            "ndcg": {"oncoagent": round(ndcg(ours), 3), "keyword": round(ndcg(keyword), 3), "random": round(rand_ndcg, 3)},
            "precision": {"oncoagent": round(precision(ours), 3), "keyword": round(precision(keyword), 3), "random": round(rand_p, 3)},
        })

    def mean(key: str, system: str) -> float | None:
        vals = [p[key][system] for p in per_topic]
        return round(sum(vals) / len(vals), 3) if vals else None

    scored = [r for r in rows if "verdict" in r]
    confusion = {LABEL_NAMES[g]: {v: sum(1 for r in scored if r["label"] == g and r["verdict"] == v) for v in VERDICTS}
                 for g in (2, 1, 0)}
    eligible = [r for r in scored if r["label"] == 2]
    others = [r for r in scored if r["label"] != 2]
    quotes = sum(r["quotes"] for r in scored)

    return {
        "summary": {
            "topics": len(per_topic), "pairs": len(pairs), "checked": len(scored),
            "failed": len(rows) - len(scored),
            "ndcg_at_5": {s: mean("ndcg", s) for s in ("oncoagent", "keyword", "random")},
            "precision_at_5": {s: mean("precision", s) for s in ("oncoagent", "keyword", "random")},
            "eligible_kept": round(sum(1 for r in eligible if r["verdict"] != "Likely Ineligible") / len(eligible), 3) if eligible else None,
            "ineligible_ruled_out": round(sum(1 for r in others if r["verdict"] == "Likely Ineligible") / len(others), 3) if others else None,
            "evidence_verified_rate": round(sum(r["verified"] for r in scored) / quotes, 3) if quotes else None,
            "criteria_cache_hits": cache_hits,
            "seconds": round(time.monotonic() - started, 1),
            "cost_usd": cost(usage),
            "usage": usage.to_dict(),
            "model": MODEL,
            "errors": usage.errors[:5],
        },
        "confusion": confusion,
        "per_topic": per_topic,
        "pairs": rows,
    }
