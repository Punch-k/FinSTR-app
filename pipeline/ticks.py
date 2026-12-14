"""Price files for the FinSTR paper-trading app (/app/).

data/quotes.json   one compact row per S&P 500 stock (about 150 KB), so a phone never loads the 2 MB screener file.
data/ticks.json    every price update of the last 7 days. A paper order fills at the price of the first update
                   AFTER it was placed (never the price the player saw), so news read elsewhere cannot be traded
                   against a stale FinSTR price. Updates outside the regular session (a forced rebuild at night or on
                   a holiday) are kept but marked s=0, and orders skip them: an order placed after the close fills at
                   the next session's first update.

The tick history is carried from the live site, like the signal record (pipeline/track.py). If it cannot be read the
file restarts from this update; pending orders older than it then fill at the oldest update that follows them.
"""
import json
import math
import os
import time
import urllib.error
import urllib.request

KEEP_DAYS = 7
QUOTE_FIELDS = ["ticker", "name", "sector", "industry", "price", "prevClose", "changePercent", "marketCapRaw",
                "signal", "signalLabel", "factors", "divRate", "divYield", "exDividendDate", "pe", "perfW", "perfM",
                "perfYTD", "high52", "low52", "earningsDate",
                # Finviz-style snapshot and screener columns (volumes in millions of shares)
                "volume", "avgVolume", "relVol", "rsi", "beta", "perfQ", "perfY", "fromHigh52", "target", "upside",
                "fpe", "ps", "pb", "peg", "eps", "roe", "profitMargin", "shortFloat", "recMean"]
FACTORS = ["trend", "momentum", "value", "quality", "growth", "risk"]


def _isnum(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _load_previous(previous_url, ua):
    if not previous_url:
        return None
    for attempt in range(3):
        try:
            req = urllib.request.Request(previous_url.rstrip("/") + "/data/ticks.json", headers={"User-Agent": ua})
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
        except Exception:  # noqa: BLE001
            pass
        time.sleep(3 * (attempt + 1))
    return None


def in_session(now_et, last_bar_date):
    """True during a trading day's regular session, plus 30 minutes after the close (the 16:20 closing update)."""
    if now_et.weekday() >= 5 or last_bar_date != now_et.date():
        return False
    mins = now_et.hour * 60 + now_et.minute
    return 9 * 60 + 30 <= mins <= 16 * 60 + 30


def _quote_row(r, lookups):
    out = []
    for k in QUOTE_FIELDS:
        v = r.get(k)
        if k in lookups:                      # sector and industry: an index into a shared list, not the repeated string
            v = lookups[k].setdefault(v, len(lookups[k])) if v else None
        elif k == "factors":
            v = [round(x) if _isnum(x) else None for x in ((v or {}).get(f) for f in FACTORS)]
        elif _isnum(v) and k not in ("marketCapRaw",):
            v = round(v, 2)
        out.append(v)
    return out


def run(rows, data_dir, previous_url, ua, now_et, last_bar_date, stale=()):
    stale = set(stale or ())
    now = int(time.time())
    live = [r for r in rows if r.get("ticker")]

    lookups = {"sector": {}, "industry": {}}       # dicts keep insertion order: value -> index
    qrows = [_quote_row(r, lookups) for r in live]
    session = 1 if in_session(now_et, last_bar_date) else 0
    with open(os.path.join(data_dir, "quotes.json"), "w", encoding="utf-8") as f:
        # session 0 = built outside the regular session: the prices are the close of priceDate, not of asOf's hour
        json.dump({"asOf": now, "session": session, "priceDate": last_bar_date.isoformat() if last_bar_date else None,
                   "fields": QUOTE_FIELDS, "factors": FACTORS,
                   "rows": qrows, "sectors": list(lookups["sector"]), "industries": list(lookups["industry"])}, f, separators=(",", ":"))

    prev = _load_previous(previous_url, ua) or {}
    tickers = sorted(r["ticker"] for r in live)
    snaps = []
    old_t = prev.get("tickers") or []
    for s in prev.get("snaps") or []:          # re-map older updates onto today's ticker list (index changes)
        if not _isnum(s.get("t")) or s["t"] < now - KEEP_DAYS * 86400 or s["t"] >= now:
            continue
        by = dict(zip(old_t, s.get("p") or []))
        snaps.append({"t": int(s["t"]), "s": 1 if s.get("s") else 0, "p": [by.get(t) for t in tickers]})
    price = {r["ticker"]: (round(r["price"], 2) if _isnum(r.get("price")) and r["ticker"] not in stale else None)
             for r in live}
    snaps.append({"t": now, "s": session, "p": [price[t] for t in tickers]})
    snaps.sort(key=lambda s: s["t"])
    with open(os.path.join(data_dir, "ticks.json"), "w", encoding="utf-8") as f:
        json.dump({"v": 1, "asOf": now, "tickers": tickers, "snaps": snaps}, f, separators=(",", ":"))
    return len(snaps)


if __name__ == "__main__":      # local test: build both files from an existing data/screener.json
    import sys
    sys.path.insert(0, os.path.dirname(__file__))
    import context
    d = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data")
    with open(os.path.join(d, "screener.json"), encoding="utf-8") as f:
        rs = json.load(f)
    n_et = context.et_now()
    print("snaps:", run(rs, d, os.environ.get("FINSTR_PREVIOUS_URL"), "FinSTR/1.0", n_et, n_et.date()))
    print("quotes.json", os.path.getsize(os.path.join(d, "quotes.json")) // 1024, "KB;",
          "ticks.json", os.path.getsize(os.path.join(d, "ticks.json")) // 1024, "KB")
