"""
Point-in-time factor archive (data/history/factors-YYYY.csv.gz).

Every run writes one line per S&P 500 stock for the US trading day: the six factor scores, the composite
signal and the raw inputs behind them (yields, margins, leverage, volatility, drawdown, growth). The last
run of a day replaces that day's lines, so each day keeps its final, after-close values.

Nothing is re-stated later, so after a few months this becomes a survivorship-free record of what the
signal saw at the time, which free data cannot rebuild afterwards. It is what will let Value, Quality and
Growth be backtested for real.

Like track.json, the site is rebuilt from scratch on every run, so the archive is carried forward from the
live site (FINSTR_PREVIOUS_URL) with an Actions-cache copy as backup; if a published year file cannot be
read and there is no backup, the run stops rather than start the year again.
"""

import csv
import gzip
import io
import json
import math
import os
import time
import urllib.error
import urllib.request

import signals

FACTORS = ["trend", "momentum", "value", "quality", "growth", "risk"]
RAW = ["price", "marketCapRaw", "ey", "fcfy", "ebitdaEv", "roe", "grossMargin", "operMargin", "netDebtEbitda",
       "epsNextYGrowth", "salesGrowthQ", "epsSurprise", "perfM", "perfH", "perfY", "vsSma50", "vsSma200",
       "volH", "maxDD12"]
COLUMNS = ["date", "ticker", "sector", "signal"] + FACTORS + RAW


def _fmt(v):
    if v is None or isinstance(v, bool):
        return ""
    if isinstance(v, (int, float)):
        if not math.isfinite(v):
            return "inf" if v > 0 else ""
        return f"{v:.6g}"
    return str(v)


def day_lines(rows, day):
    df = signals.factor_inputs(rows)
    out = []
    for i, r in enumerate(rows):
        fac = r.get("factors") or {}
        line = {"date": day, "ticker": r["ticker"], "sector": r.get("sector"), "signal": r.get("signal")}
        line.update({k: fac.get(k) for k in FACTORS})
        for k in RAW:
            v = df[k].iloc[i] if k in df.columns else r.get(k)
            line[k] = None if v is None or (isinstance(v, float) and math.isnan(v)) else (float(v) if not isinstance(v, str) else v)
        out.append({k: _fmt(line[k]) for k in COLUMNS})
    return out


def read_gz(raw):
    text = gzip.decompress(raw).decode("utf-8")
    return list(csv.DictReader(io.StringIO(text)))


def write_gz(path, lines):
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=COLUMNS, lineterminator="\n")
    w.writeheader()
    w.writerows(lines)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with gzip.open(path, "wb", compresslevel=9) as f:
        f.write(buf.getvalue().encode("utf-8"))


def _fetch(url, ua):
    """bytes, None for 'not published yet', or raises after retries."""
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": ua})
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
        except Exception:  # noqa: BLE001
            pass
        time.sleep(5 * (attempt + 1))
    raise OSError(url)


def merge(old_lines, new_lines, day):
    """Old lines minus the given day, plus the new day's lines, sorted by date then ticker."""
    keep = [x for x in old_lines if x["date"] != day]
    return sorted(keep + new_lines, key=lambda x: (x["date"], x["ticker"]))


def run(rows, data_dir, day, previous_url, cache_dir, ua):
    """Writes data/history/factors-<year>.csv.gz (+ index.json listing every year file)."""
    hist_dir = os.path.join(data_dir, "history")
    os.makedirs(hist_dir, exist_ok=True)
    index, live_ok = None, not previous_url
    if previous_url:
        try:
            raw = _fetch(previous_url.rstrip("/") + "/data/history/index.json", ua)
            index, live_ok = (json.loads(raw.decode("utf-8")) if raw else {"files": []}), True
        except (OSError, ValueError):
            index = None
    cached_index = os.path.join(cache_dir, "index.json") if cache_dir else None
    if index is None and cached_index and os.path.exists(cached_index):
        with open(cached_index, encoding="utf-8") as f:
            index = json.load(f)
    if index is None and not live_ok:
        raise SystemExit("archive: the live archive index could not be read and there is no backup copy; stopping.")
    index = index or {"files": []}
    year_file = f"factors-{day[:4]}.csv.gz"
    files = sorted(set(index.get("files", [])) | {year_file})
    for name in files:
        lines, raw = [], None
        if previous_url and name in index.get("files", []):
            try:
                raw = _fetch(previous_url.rstrip("/") + "/data/history/" + name, ua)
            except OSError:
                raw = None
            if raw is None and cache_dir and os.path.exists(os.path.join(cache_dir, name)):
                with open(os.path.join(cache_dir, name), "rb") as f:
                    raw = f.read()
            if raw is None:
                raise SystemExit(f"archive: {name} is published but could not be read and there is no backup copy; "
                                 "stopping so the point-in-time record is not cut short.")
        elif cache_dir and os.path.exists(os.path.join(cache_dir, name)):
            with open(os.path.join(cache_dir, name), "rb") as f:
                raw = f.read()
        if raw:
            lines = read_gz(raw)
        if name == year_file:
            lines = year_lines = merge(lines, day_lines(rows, day), day)
        write_gz(os.path.join(hist_dir, name), lines)
    meta = {"files": files, "columns": COLUMNS, "updated": day, "daysThisYear": len({x["date"] for x in year_lines}),
            "note": "One line per stock per trading day; the last run of a day wins. Factor scores are 0-100 "
                    "percentiles; ey, fcfy, ebitdaEv are yields; netDebtEbitda 'inf' means net debt with EBITDA <= 0."}
    with open(os.path.join(hist_dir, "index.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, separators=(",", ":"))
    return meta
