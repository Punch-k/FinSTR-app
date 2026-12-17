"""
Checks a freshly built data/ folder before it is published, and splits the screener for the site's first load.

    python pipeline/validate.py            # exits 1 (and the deploy stops) if the snapshot looks broken

When the check fails, the workflow stops before deploying, so the last good snapshot stays live.

split_screener(rows) -> (lite, extra)
    lite   every field except the two heavy lists (news, insiderTransactions): what the site needs to draw its
           first screen (about half the download). Written to data/screener-lite.json.
    extra  {ticker: {news, insiderTransactions}}: fetched by the site only when a stock's news or the insider
           view is opened. Written to data/screener-extra.json.
data/screener.json keeps every field, unchanged, for the pipeline scripts, the MCP server and outside users.
"""

import json
import math
import os
import sys
import time

HEAVY = ("news", "insiderTransactions")
MIN_ROWS = 450            # the S&P 500 has ~503 members; keep-last-good refills tickers a run fails to fetch
MIN_PRICED = 0.95         # share of rows that must carry a real price
MIN_SIGNALED = 0.90       # share of rows that must carry a 0-100 signal
MAX_AGE_HOURS = 3         # meta.json must be from this run


def split_screener(rows):
    lite = [{k: v for k, v in r.items() if k not in HEAVY} for r in rows]
    extra = {r["ticker"]: {k: r[k] for k in HEAVY if r.get(k)} for r in rows if r.get("ticker")}
    return lite, extra


def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _load(data, name):
    with open(os.path.join(data, name), encoding="utf-8") as f:
        return json.load(f)


def check(data, now=None):
    """Returns a list of problems (empty = the snapshot is fit to publish)."""
    now = now or time.time()
    problems = []
    try:
        rows = _load(data, "screener.json")
    except Exception as e:  # noqa: BLE001
        return [f"screener.json unreadable: {e}"]
    if not isinstance(rows, list):
        return ["screener.json is not a list"]
    n = len(rows)
    tickers = [r.get("ticker") for r in rows if isinstance(r, dict)]
    if n < MIN_ROWS:
        problems.append(f"screener.json has {n} rows (expected at least {MIN_ROWS})")
    if len(set(tickers)) != n or None in tickers:
        problems.append("screener.json has missing or duplicate tickers")
    if n:
        priced = sum(1 for r in rows if _num(r.get("price")) and r["price"] > 0) / n
        if priced < MIN_PRICED:
            problems.append(f"only {priced:.0%} of rows have a price (expected {MIN_PRICED:.0%})")
        signaled = sum(1 for r in rows if _num(r.get("signal")) and 0 <= r["signal"] <= 100) / n
        if signaled < MIN_SIGNALED:
            problems.append(f"only {signaled:.0%} of rows have a 0-100 signal (expected {MIN_SIGNALED:.0%})")

    try:
        lite = _load(data, "screener-lite.json")
        extra = _load(data, "screener-extra.json")
    except Exception as e:  # noqa: BLE001
        problems.append(f"screener-lite.json / screener-extra.json unreadable: {e}")
    else:
        if [r.get("ticker") for r in lite] != tickers:
            problems.append("screener-lite.json does not match screener.json row for row")
        if any(k in r for r in lite for k in HEAVY):
            problems.append("screener-lite.json still carries news or insider lists")
        if not set(extra) <= set(tickers):
            problems.append("screener-extra.json has tickers that are not in screener.json")

    try:
        gen = _load(data, "meta.json")["generatedAt"]
        age = (now - gen) / 3600
        if age > MAX_AGE_HOURS or age < -0.25:
            problems.append(f"meta.json generatedAt is {age:.1f} hours old (expected under {MAX_AGE_HOURS})")
    except Exception as e:  # noqa: BLE001
        problems.append(f"meta.json unreadable: {e}")

    for name in ("markets.json", "news.json", "signals.json"):
        try:
            _load(data, name)
        except Exception as e:  # noqa: BLE001
            problems.append(f"{name} unreadable: {e}")
    return problems


def main():
    data = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), "..", "data")
    problems = check(data)
    for p in problems:
        print(f"::error::{p}")
    if problems:
        print("Snapshot rejected: the live site keeps the last good data.")
        return 1
    print("Snapshot OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
