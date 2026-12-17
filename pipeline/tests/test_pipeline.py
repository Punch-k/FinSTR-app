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
            "salesGrowthQ": -5 + 25 * k, "epsSurprise": -5 + 15 * k, "volM": 4 - 3 * k, "fromHigh52": -40 + 38 * k}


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
    for k in ("pe", "pfcf", "evEbitda", "epsNextYGrowth", "salesGrowthQ", "epsSurprise"):
        rows[2].pop(k)
    signals.score_rows(rows, {})
    assert rows[2]["factors"]["value"] is None
    assert rows[2]["signal"] is not None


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
    assert st["days"] == days - 1 and st["snapshots"] == 1
    assert st["cumTop"] > st["cumUniverse"] > st["cumBottom"]
    assert st["hitRate"] == 100.0
    assert rec["snapshots"][0] == {"date": "2026-12-01", "top": ["UP"], "bottom": ["DOWN"]}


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
