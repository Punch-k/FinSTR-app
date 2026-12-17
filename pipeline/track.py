"""
Live, out-of-sample record of the FinSTR Signal (data/track.json).

Each trading day the pipeline saves which S&P 500 stocks are in the top fifth (signal 80+) and bottom fifth
(below 20). Each saved list is then held, equal-weight, from that day's close to the next trading day's close
and compared with every S&P 500 stock equal-weight. Picks are saved before the returns they are measured on,
so this record cannot be fitted after the fact. It complements the backtest in signals.json.

The site is rebuilt from scratch on every run, so the record is carried forward from the live site
(FINSTR_PREVIOUS_URL) with an Actions-cache copy as backup. If neither can be read, the run stops rather
than silently starting a new record.
"""

import json
import math
import os
import time
import urllib.error
import urllib.request

import pandas as pd

METHOD = ("Each trading day FinSTR saves which S&P 500 stocks are in the top fifth (signal 80+) and the bottom fifth "
          "(below 20), before their returns happen. Headline: the first list saved in each calendar month is held "
          "equal-weight (buy and hold) until the first list of the next month, matching the monthly rhythm of the "
          "backtest and Autopilot, and compared with all S&P 500 stocks equal-weight. A second check holds every daily "
          "list for 21 trading days. Price returns, before costs and dividends; a few months of data are mostly noise.")
HOLD = 21   # trading days for the rolling check

def _isnum(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def load(previous_url, cache_path, ua):
    """Returns (record or None, live_ok). live_ok is False when the live copy exists but could not be read."""
    found, live_ok = [], True
    if previous_url:
        live_ok = False
        for attempt in range(3):
            try:
                req = urllib.request.Request(previous_url.rstrip("/") + "/data/track.json", headers={"User-Agent": ua})
                with urllib.request.urlopen(req, timeout=30) as r:
                    found.append(json.loads(r.read().decode("utf-8")))
                live_ok = True
                break
            except urllib.error.HTTPError as e:
                if e.code == 404:          # not published yet: a first run
                    live_ok = True
                    break
            except Exception:  # noqa: BLE001
                pass
            time.sleep(5 * (attempt + 1))
    if cache_path and os.path.exists(cache_path):
        try:
            with open(cache_path, encoding="utf-8") as f:
                found.append(json.load(f))
        except Exception:  # noqa: BLE001
            pass
    best = max(found, key=lambda t: len(t.get("snapshots") or []), default=None)
    return best, live_ok


def update(prev, rows, hist, day, provisional=False):
    """Adds/replaces today's picks (the last run of a day wins) and re-measures the whole record."""
    snaps = {s["date"]: s for s in (prev or {}).get("snapshots", [])}
    top = sorted(r["ticker"] for r in rows if _isnum(r.get("signal")) and r["signal"] >= 80)
    bottom = sorted(r["ticker"] for r in rows if _isnum(r.get("signal")) and r["signal"] < 20)
    if top and bottom:
        snaps[day] = {"date": day, "top": top, "bottom": bottom}
    snaps = [snaps[d] for d in sorted(snaps)]
    series, stats, months = evaluate(snaps, hist, [r["ticker"] for r in rows])
    if stats is not None:
        stats["provisional"] = bool(provisional and series and series[-1]["d"] == day)
    return {"version": 2, "started": snaps[0]["date"] if snaps else day, "updated": day, "method": METHOD,
            "methodChanges": [{"date": "2026-12-17", "note": "Headline changed from a daily to a monthly hold; Value now "
                               "ranks yields, Quality uses net debt/EBITDA, Low Risk uses 6-month volatility and the "
                               "worst 12-month drawdown. Lists saved before this date used the earlier factors."}],
            "stats": stats, "months": months, "series": series, "snapshots": snaps}


def cohorts(snaps):
    """The first saved list of each calendar month."""
    out, seen = [], set()
    for sn in snaps:
        m = sn["date"][:7]
        if m not in seen:
            seen.add(m)
            out.append(sn)
    return out


def _basket(px, a, b, names):
    """Equal-weight buy-and-hold return path of names from row a (exclusive) to row b (inclusive)."""
    cols = [t for t in names if t in px.columns]
    if not cols:
        return None
    base = px.iloc[a][cols]
    rel = px.iloc[a + 1: b + 1][cols].div(base).ffill()
    rel = rel.loc[:, base.notna()]
    return rel.mean(axis=1) if rel.shape[1] else None


def evaluate(snaps, hist, tickers):
    if not snaps:
        return [], None, []
    start = snaps[0]["date"]
    px = pd.DataFrame({t: hist[t]["Close"] for t in tickers if t in hist}).sort_index()
    px = px[px.index >= pd.Timestamp(start)]
    if px.empty:
        return [], {"days": 0, "snapshots": len(snaps), "cohorts": 0}, []
    dates = [d.strftime("%Y-%m-%d") for d in px.index]
    pos = lambda d: max((i for i, x in enumerate(dates) if x <= d), default=None)
    universe = list(px.columns)

    # headline: monthly cohorts, chained
    coh = cohorts(snaps)
    vals = {"top": 100.0, "bottom": 100.0, "universe": 100.0}
    series = [{"d": dates[pos(coh[0]["date"]) or 0], **vals}]
    months, days = [], 0
    for n, c in enumerate(coh):
        a = pos(c["date"])
        b = pos(coh[n + 1]["date"]) if n + 1 < len(coh) else len(dates) - 1
        if a is None or b is None or b <= a:
            continue
        paths = {"top": _basket(px, a, b, c["top"]), "bottom": _basket(px, a, b, c["bottom"]),
                 "universe": _basket(px, a, b, universe)}
        if any(p is None for p in paths.values()):
            continue
        base = dict(vals)
        for i in range(b - a):
            pt = {k: round(base[k] * float(paths[k].iloc[i]), 3) for k in vals}
            series.append({"d": dates[a + 1 + i], **pt})
        vals = {k: base[k] * float(paths[k].iloc[-1]) for k in vals}
        r = {k: round((float(paths[k].iloc[-1]) - 1) * 100, 2) for k in vals}
        months.append({"start": dates[a], "end": dates[b], "complete": n + 1 < len(coh), **r})
        days += b - a

    # second check: every daily list held HOLD trading days (only lists whose holding period has ended)
    roll = []
    for sn in snaps:
        a = pos(sn["date"])
        if a is None or a + HOLD >= len(dates):
            continue
        b = a + HOLD
        p = {k: _basket(px, a, b, names) for k, names in (("top", sn["top"]), ("bottom", sn["bottom"]), ("universe", universe))}
        if all(v is not None for v in p.values()):
            roll.append({k: (float(v.iloc[-1]) - 1) * 100 for k, v in p.items()})

    done = [m for m in months if m["complete"]]
    stats = {"days": days, "snapshots": len(snaps), "cohorts": len(months), "completeMonths": len(done),
             "cumTop": round(vals["top"] - 100, 2), "cumBottom": round(vals["bottom"] - 100, 2),
             "cumUniverse": round(vals["universe"] - 100, 2),
             "hitRate": round(sum(m["top"] > m["universe"] for m in done) / len(done) * 100, 1) if done else None,
             "rolling": {"hold": HOLD, "lists": len(roll),
                         "avgTop": round(sum(r["top"] for r in roll) / len(roll), 2) if roll else None,
                         "avgBottom": round(sum(r["bottom"] for r in roll) / len(roll), 2) if roll else None,
                         "avgUniverse": round(sum(r["universe"] for r in roll) / len(roll), 2) if roll else None,
                         "hitRate": round(sum(r["top"] > r["universe"] for r in roll) / len(roll) * 100, 1) if roll else None}}
    return series, stats, months
