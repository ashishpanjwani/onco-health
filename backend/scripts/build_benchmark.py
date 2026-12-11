"""Build the trial-matching benchmark from TREC Clinical Trials 2021 + 2022 (no AI calls, free).

TREC Clinical Trials is a public benchmark run by NIST: patient descriptions ("topics") written by
clinicians, and for each one, trials judged by medical experts as
    2 = eligible, 1 = excluded (relevant disease, but the patient fails the criteria), 0 = not relevant.

This script:
  1. Downloads the official topics and judgments (qrels)
  2. Keeps the oncology topics (cancer patients)
  3. Samples a fixed, seeded set of judged trials per topic: 4 eligible, 3 excluded, 3 not relevant
     (fewer if a topic has fewer), so a full run costs about $0.50 on Haiku
  4. Fetches each trial's current record from ClinicalTrials.gov
  5. Saves data/benchmark/trec_ct_oncology.json

Usage (from backend/):  python -m scripts.build_benchmark [--per-label 4 3 3] [--seed 7]
"""

import argparse
import asyncio
import json
import random
import re
import sys
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from agents.trials_fetcher import CTGOV_BASE, _normalize  # noqa: E402

OUT = Path(__file__).resolve().parents[1] / "data" / "benchmark" / "trec_ct_oncology.json"
SOURCES = {
    2021: ("https://trec-cds.org/topics2021.xml", "https://trec.nist.gov/data/trials/qrels2021.txt"),
    2022: ("https://trec-cds.org/topics2022.xml", "https://trec.nist.gov/data/trials/qrels2022.txt"),
}
ONCOLOGY = re.compile(
    r"cancer|carcinoma|tumou?r|neoplasm|lymphoma|leuka?emia|melanoma|sarcoma|glioma|glioblastoma|"
    r"astrocytoma|myeloma|blastoma|metasta|malignan|oncolog",
    re.I,
)


async def download(client: httpx.AsyncClient, url: str) -> str:
    r = await client.get(url, follow_redirects=True)
    r.raise_for_status()
    return r.text


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--per-label", nargs=3, type=int, default=[4, 3, 3], metavar=("ELIGIBLE", "EXCLUDED", "NOT_RELEVANT"))
    ap.add_argument("--seed", type=int, default=7)
    args = ap.parse_args()
    quota = {2: args.per_label[0], 1: args.per_label[1], 0: args.per_label[2]}
    rng = random.Random(args.seed)

    topics, judged = [], defaultdict(lambda: defaultdict(list))
    async with httpx.AsyncClient(timeout=60.0) as client:
        for year, (topics_url, qrels_url) in SOURCES.items():
            root = ET.fromstring(await download(client, topics_url))
            for t in root:
                text = " ".join((t.text or "").split())
                if ONCOLOGY.search(text):
                    topics.append({"topic_id": f"{year}-{t.get('number')}", "year": year, "text": text})
            for line in (await download(client, qrels_url)).splitlines():
                parts = line.split()
                if len(parts) == 4:
                    judged[f"{year}-{parts[0]}"][int(parts[3])].append(parts[2])

    for t in topics:
        picks = []
        for label, n in quota.items():
            pool = sorted(judged[t["topic_id"]][label])
            picks += [{"trial_id": nct, "label": label} for nct in rng.sample(pool, min(n, len(pool)))]
        t["candidates"] = picks
    print(f"{len(topics)} oncology topics, {sum(len(t['candidates']) for t in topics)} judged pairs")

    # ClinicalTrials.gov rate-limits parallel requests, so fetch in batches with filter.ids.
    ids = sorted({c["trial_id"] for t in topics for c in t["candidates"]})
    trials = {}
    async with httpx.AsyncClient(timeout=60.0) as client:
        for i in range(0, len(ids), 50):
            batch = ids[i:i + 50]
            for attempt in range(4):
                r = await client.get(CTGOV_BASE, params={"filter.ids": ",".join(batch), "pageSize": 50})
                if r.status_code != 429:
                    break
                await asyncio.sleep(5 * (attempt + 1))
            r.raise_for_status()
            for study in r.json().get("studies", []):
                t = _normalize(study)
                trials[t["trial_id"]] = t
            await asyncio.sleep(1)
    missing = [n for n in ids if n not in trials]
    for t in topics:
        t["candidates"] = [c for c in t["candidates"] if c["trial_id"] in trials and trials[c["trial_id"]].get("eligibility_criteria")]

    keep = ("trial_id", "title", "phase", "status", "cancer_type", "intervention", "eligibility_criteria",
            "minimum_age", "maximum_age", "sex", "url")
    data = {
        "name": "TREC Clinical Trials 2021-2022, oncology topics",
        "description": "Cancer patient descriptions written by clinicians, with trials judged by medical experts "
                       "as eligible, excluded or not relevant (NIST TREC Clinical Trials track).",
        "sources": {str(y): {"topics": a, "judgments": b} for y, (a, b) in SOURCES.items()},
        "sampling": {"per_topic": {"eligible": quota[2], "excluded": quota[1], "not_relevant": quota[0]}, "seed": args.seed},
        "note": "Trial text is the current ClinicalTrials.gov record, which may have been edited since the experts judged it.",
        "topics": topics,
        "trials": {k: {f: v.get(f) for f in keep} for k, v in trials.items()},
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(data, indent=1))
    pairs = sum(len(t["candidates"]) for t in topics)
    print(f"saved {OUT.name}: {len(topics)} topics, {pairs} pairs, {len(trials)} trials, {OUT.stat().st_size // 1024} KB")
    if missing:
        print(f"{len(missing)} trials unavailable:", missing[:5])


if __name__ == "__main__":
    asyncio.run(main())
