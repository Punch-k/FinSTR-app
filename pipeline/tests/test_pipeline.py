"""Tests for the live pipeline's own logic (no network): signal engine, live record, refresh slots, session pace,
the screener split and the pre-publish check.  Run: python -m pytest -q pipeline/tests"""

import datetime as dt
import json
import os
import sys
import time

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import archive  # noqa: E402
import context  # noqa: E402
import freshness  # noqa: E402
import signals  # noqa: E402
import track  # noqa: E402
import validate  # noqa: E402

ET = freshness.ET


# ---------- signal engine ----------
def test_label_boundaries():
    assert signals.label(80) == "Strong" and signals.label(79.9) == "Positive"
    assert signals.label(40) == "Neutral" and signals.label(0) == "Very Weak"
    assert signals.label(None) is None and signals.label(float("nan")) is None


def _row(t, sector, k):
    """k = 0..1: higher k means better on every factor."""
    return {"ticker": t, "sector": sector, "vsSma50": -10 + 20 * k, "vsSma200": -15 + 30 * k, "sma50": 100 + k,
            "sma200": 100, "perfY": -20 + 60 * k, "perfM": 1, "perfH": -10 + 30 * k, "pe": 40 - 30 * k,
            "pfcf": 40 - 30 * k, "evEbitda": 30 - 20 * k, "roe": 5 + 30 * k, "grossMargin": 20 + 50 * k,
            "operMargin": 5 + 30 * k, "debtEq": 3 - 2.5 * k, "epsNextYGrowth": -5 + 30 * k,
            "salesGrowthQ": -5 + 25 * k, "epsSurprise": -5 + 15 * k, "volM": 4 - 3 * k, "fromHigh52": -40 + 38 * k,
            "price": 100, "eps": 2.5 + 7.5 * k, "marketCapRaw": 1e10, "fcf": 2.5e8 + 7.5e8 * k, "ev": 1e10,
            "ebitda": 3e8 + 7e8 * k, "debt": 5e9 - 4e9 * k, "cash": 1e9, "volH": 4 - 3 * k, "maxDD12": -45 + 40 * k}


def test_score_rows_ranks_the_best_stock_highest():
    rows = [_row(f"T{i}", "Tech" if i % 2 else "Banks", i / 9) for i in range(10)]
    signals.score_rows(rows, {})
    sig = [r["signal"] for r in rows]
    assert all(0 <= s <= 100 for s in sig)
    assert sig.index(max(sig)) == 9 and sig.index(min(sig)) == 0
    for r in rows:
        assert r["signalLabel"] == signals.label(r["signal"])
        assert set(r["factors"]) == set(signals.WEIGHTS)
        assert isinstance(r["reasons"], list)


def test_score_rows_uses_whatever_factors_a_stock_has():
    rows = [_row(f"T{i}", "Tech", i / 4) for i in range(5)]
    for k in ("eps", "fcf", "ebitda", "epsNextYGrowth", "salesGrowthQ", "epsSurprise"):
        rows[2].pop(k)
    signals.score_rows(rows, {})
    assert rows[2]["factors"]["value"] is None
    assert rows[2]["signal"] is not None


def test_a_loss_ranks_last_on_value_instead_of_dropping_out():
    rows = [_row(f"T{i}", "Tech", 0.5) for i in range(5)]
    rows[0]["eps"], rows[0]["fcf"], rows[0]["ebitda"] = -3, -1e8, -1e8
    rows[4]["eps"], rows[4]["fcf"], rows[4]["ebitda"] = 9, 9e8, 9e8
    signals.score_rows(rows, {})
    vals = [r["factors"]["value"] for r in rows]
    assert vals[0] is not None and vals[0] == min(vals) and vals[4] == max(vals)
    assert any("Loss-making" in x for x in rows[0]["reasons"])


def test_leverage_net_cash_best_negative_ebitda_with_debt_worst():
    base = {"ticker": "X", "price": 10, "ev": 1e9}
    rows = [dict(base, ticker="CASH", debt=1e8, cash=5e8, ebitda=1e8),
            dict(base, ticker="MID", debt=4e8, cash=1e8, ebitda=1e8),
            dict(base, ticker="BAD", debt=4e8, cash=1e8, ebitda=-5e7),
            dict(base, ticker="NA", debt=4e8, cash=1e8)]
    lev = signals.factor_inputs(rows)["netDebtEbitda"].tolist()
    assert lev[0] < 0 < lev[1] == pytest.approx(3.0)
    assert lev[2] == float("inf") and np.isnan(lev[3])


def test_weights_sum_to_one():
    assert sum(signals.WEIGHTS.values()) == pytest.approx(1.0)


# ---------- live signal record ----------
def _hist(days, prices):
    idx = pd.bdate_range("2026-12-01", periods=days)
    return {t: pd.DataFrame({"Close": p}, index=idx) for t, p in prices.items()}


def test_track_measures_top_vs_bottom_vs_universe():
    # UP rises 1%/day, DOWN falls 1%/day, FLAT stays put
    days = 6
    hist = _hist(days, {"UP": [100 * 1.01 ** i for i in range(days)], "DOWN": [100 * 0.99 ** i for i in range(days)],
                        "FLAT": [100.0] * days})
    rows = [{"ticker": "UP", "signal": 90}, {"ticker": "DOWN", "signal": 10}, {"ticker": "FLAT", "signal": 50}]
    rec = track.update(None, rows, hist, "2026-12-01")
    st = rec["stats"]
    assert st["days"] == days - 1 and st["snapshots"] == 1 and st["cohorts"] == 1
    assert st["cumTop"] > st["cumUniverse"] > st["cumBottom"]
    assert st["hitRate"] is None and st["completeMonths"] == 0     # the only month is still open
    assert rec["snapshots"][0] == {"date": "2026-12-01", "top": ["UP"], "bottom": ["DOWN"]}


def test_track_holds_the_first_list_of_each_month_until_the_next():
    idx = pd.bdate_range("2026-11-24", periods=30)          # Nov 24 .. Jan 2
    up, down = [100 * 1.01 ** i for i in range(30)], [100 * 0.99 ** i for i in range(30)]
    hist = {"UP": pd.DataFrame({"Close": up}, index=idx), "DOWN": pd.DataFrame({"Close": down}, index=idx),
            "FLAT": pd.DataFrame({"Close": [100.0] * 30}, index=idx)}
    rows = [{"ticker": "UP", "signal": 90}, {"ticker": "DOWN", "signal": 10}, {"ticker": "FLAT", "signal": 50}]
    swap = [{"ticker": "UP", "signal": 10}, {"ticker": "DOWN", "signal": 90}, {"ticker": "FLAT", "signal": 50}]
    rec = track.update(None, rows, hist, "2026-11-24")
    rec = track.update(rec, swap, hist, "2026-11-25")       # same month: not a new cohort
    rec = track.update(rec, rows, hist, "2026-12-01")
    m = rec["months"]
    assert [x["start"] for x in m] == ["2026-11-24", "2026-12-01"]
    assert m[0]["end"] == "2026-12-01" and m[0]["complete"] and not m[1]["complete"]
    assert m[0]["top"] > m[0]["universe"] > m[0]["bottom"]     # the Nov 24 list (UP on top) was held all month
    st = rec["stats"]
    assert st["completeMonths"] == 1 and st["hitRate"] == 100.0
    assert st["rolling"]["lists"] == 3 and st["rolling"]["hold"] == 21   # all three lists have 21 days behind them


def test_track_last_run_of_a_day_wins_and_history_is_kept():
    hist = _hist(3, {"A": [1, 1, 1], "B": [1, 1, 1]})
    rec = track.update(None, [{"ticker": "A", "signal": 90}, {"ticker": "B", "signal": 5}], hist, "2026-12-01")
    rec = track.update(rec, [{"ticker": "B", "signal": 90}, {"ticker": "A", "signal": 5}], hist, "2026-12-01")
    assert len(rec["snapshots"]) == 1 and rec["snapshots"][0]["top"] == ["B"]
    rec = track.update(rec, [{"ticker": "A", "signal": 90}, {"ticker": "B", "signal": 5}], hist, "2026-12-02")
    assert [s["date"] for s in rec["snapshots"]] == ["2026-12-01", "2026-12-02"]


def test_track_needs_both_ends_to_record_a_day():
    hist = _hist(3, {"A": [1, 1, 1]})
    rec = track.update(None, [{"ticker": "A", "signal": 90}], hist, "2026-12-01")
    assert rec["snapshots"] == []


# ---------- refresh slots and session pace ----------
@pytest.mark.parametrize("now, expected", [
    (dt.datetime(2026, 12, 16, 12, 45, tzinfo=ET), dt.datetime(2026, 12, 16, 12, 30, tzinfo=ET)),   # Wed midday
    (dt.datetime(2026, 12, 16, 9, 0, tzinfo=ET), dt.datetime(2026, 12, 15, 16, 20, tzinfo=ET)),     # before 10:30
    (dt.datetime(2026, 12, 19, 14, 0, tzinfo=ET), dt.datetime(2026, 12, 18, 16, 20, tzinfo=ET)),    # Saturday
    (dt.datetime(2026, 12, 21, 10, 0, tzinfo=ET), dt.datetime(2026, 12, 18, 16, 20, tzinfo=ET)),    # Monday early
])
def test_latest_slot(now, expected):
    assert freshness.latest_slot(now) == expected


def test_session_pace():
    wed = dt.date(2026, 12, 16)
    at = lambda h, m: dt.datetime(2026, 12, 16, h, m, tzinfo=ET)
    assert context.session_pace(wed, at(17, 0)) == 1.0                       # after the close
    assert context.session_pace(dt.date(2026, 12, 15), at(12, 0)) == 1.0     # yesterday's bar
    mid = context.session_pace(wed, at(12, 0))
    assert 0 < mid < 1
    assert context.session_pace(wed, at(10, 0)) < mid < context.session_pace(wed, at(15, 0))


# ---------- screener split and pre-publish check ----------
def _snapshot(tmp_path, rows, generated=None):
    lite, extra = validate.split_screener(rows)
    files = {"screener.json": rows, "screener-lite.json": lite, "screener-extra.json": extra,
             "meta.json": {"generatedAt": generated or int(time.time())},
             "markets.json": {}, "news.json": {}, "signals.json": {}}
    for name, obj in files.items():
        (tmp_path / name).write_text(json.dumps(obj))
    return tmp_path


def _rows(n=503):
    return [{"ticker": f"T{i}", "price": 10.0 + i, "signal": i % 101, "news": [{"title": "x"}],
             "insiderTransactions": [{"shares": 1}] if i % 2 else []} for i in range(n)]


def test_split_screener_keeps_every_light_field():
    rows = _rows(4)
    lite, extra = validate.split_screener(rows)
    assert [r["ticker"] for r in lite] == ["T0", "T1", "T2", "T3"]
    assert all("news" not in r and "insiderTransactions" not in r and "price" in r for r in lite)
    assert extra["T1"] == {"news": [{"title": "x"}], "insiderTransactions": [{"shares": 1}]}
    assert extra["T0"] == {"news": [{"title": "x"}]}            # empty lists are left out
    assert "news" in rows[0]                                     # the full rows are not modified


def test_check_accepts_a_good_snapshot(tmp_path):
    assert validate.check(_snapshot(tmp_path, _rows())) == []


def test_check_rejects_a_short_snapshot(tmp_path):
    assert any("rows" in p for p in validate.check(_snapshot(tmp_path, _rows(100))))


def test_check_rejects_missing_prices(tmp_path):
    rows = _rows()
    for r in rows[:100]:
        r["price"] = None
    assert any("price" in p for p in validate.check(_snapshot(tmp_path, rows)))


def test_check_rejects_stale_meta(tmp_path):
    assert any("hours old" in p for p in validate.check(_snapshot(tmp_path, _rows(), generated=int(time.time()) - 6 * 3600)))


def test_check_rejects_lite_out_of_step(tmp_path):
    d = _snapshot(tmp_path, _rows())
    (d / "screener-lite.json").write_text(json.dumps(validate.split_screener(_rows(502))[0]))
    assert any("row for row" in p for p in validate.check(d))


# ---------- point-in-time archive ----------
def test_archive_keeps_one_set_of_lines_per_day_and_round_trips(tmp_path):
    rows = [_row(f"T{i}", "Tech", i / 4) for i in range(5)]
    signals.score_rows(rows, {})
    archive.run(rows, str(tmp_path), "2026-12-16", None, None, "test")
    rows[0]["factors"]["trend"] = 1
    meta = archive.run(rows, str(tmp_path), "2026-12-16", None, str(tmp_path / "history"), "test")   # same day again
    meta = archive.run(rows, str(tmp_path), "2026-12-17", None, str(tmp_path / "history"), "test")
    lines = archive.read_gz((tmp_path / "history" / "factors-2026.csv.gz").read_bytes())
    assert len(lines) == 10 and meta["daysThisYear"] == 2
    assert list(lines[0]) == archive.COLUMNS
    first = [x for x in lines if x["date"] == "2026-12-16" and x["ticker"] == "T0"]
    assert len(first) == 1 and first[0]["trend"] == "1"
    assert float(first[0]["ey"]) == pytest.approx(0.025)
