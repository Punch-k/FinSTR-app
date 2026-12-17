# Possible upgrades and use cases (assessed 2026-11-30)

These are candidate upgrades, not commitments. Each has a verdict, why, and the honest constraints.

## 1. "Backtest this screen" (DuckDB-Wasm, lazy-loaded): recommended, medium-large

**Use case.** A user builds a screen, taps **Backtest this screen**, and within seconds, on their own device, sees that exact screen replayed monthly over 5 years against the S&P 500. They get an equity curve, CAGR, max drawdown, Sharpe ratio, and hit rate against the index. Tools that do this usually charge a monthly fee; FinSTR does it at zero server cost.

**How it fits the current code**
- **Factors.** Only the three price-based factors can be rebuilt at past dates:
  - **trend:** price vs SMA50 and SMA200, and SMA50 vs SMA200
  - **momentum:** 12-1 month return and 6-month return
  - **risk:** 6-month volatility and the worst drawdown over 12 months (changed 2026-12-17 from 21-day volatility and distance from the 52-week high)
  - This is the same logic as `_price_factors()` in `pipeline/signals.py`. The existing `backtest()` already tests the price composite (top and bottom fifth, last 12 months).
- **Screener filters** that are price-derived also backtest point-in-time: perf, RSI, SMA distance, volatility, 52-week high/low distance, and relative volume.
- **Fundamental filters** (P/E, margins, analyst ratings, growth) are **today's snapshot only**. Free data has no point-in-time history. These filters must be shown as "not backtestable", or run with a loud "uses today's values; results optimistic" banner. Silently using them would be look-ahead bias.
- **Survivorship bias** comes from using today's S&P 500 members for the whole period. State it on every result, as `backtest()["method"]` already does.

**Build plan**
1. **Data export.** The pipeline already downloads 5-year daily history (`fetch.py`, `period="5y"`), but nothing in `data/` exposes it. Export `data/history_5y.parquet` from the existing GitHub Actions run:
   - columns: date, ticker, adj close, volume
   - ZSTD compression, sorted by (date, ticker), with row-group statistics
   - about 600k rows, likely 6–10 MB
2. **Engine.** Add a "Backtest this screen" button that `import()`s DuckDB-Wasm inside a **Web Worker**, only on click. The main page stays plain JS, so screener speed and mobile first paint are unchanged.
3. **Translation.** Turn the screener's active rules (`[field, op, a, b]` format, shared JS/Python) into SQL evaluated at each month-end with only data up to that date. Pick the matches, equal weight, and measure next-month returns. Compute stats in SQL with window functions.
4. **Chart.** Draw the result with the library already in use: **Lightweight Charts 4.1.3**, an `addAreaSeries` line (2px, `--pos` #26a65b / `--neg` #ef5350, 28% fill fading out) for the screen, plus an `addLineSeries` for the S&P 500. This is the same pattern as the portfolio-vs-SPY chart, so it looks native.
5. **Disclosures** on the results panel: survivorship, no trading costs, monthly rebalance, and which filters were skipped as not point-in-time.

## 2. Bring-your-own AI key / local Ollama for digests: recommended, small-medium

**Use case.** Users get AI portfolio summaries generated in *their* browser with their own key or local model, so FinSTR never pays LLM costs.
- The key is stored only on the device (never synced to the account, never sent to FinSTR), with a warning against keys that have high spending limits.
- A local Ollama needs `OLLAMA_ORIGINS` to allow `punch-k.github.io`. Ship a one-step guide and a **Test connection** button.
- Call Ollama's native `/api/chat` with a capped `num_ctx`, not the OpenAI-compatible endpoint. The 131k default context used about 18 GB and froze Chrome; the digest already uses this fix.
- Reuse `digest.py`'s number, ticker and sector guards in JS, so in-browser summaries are checked the same way.

## 3. LLM evaluation harness for the AI digest: worth it, small

**Use case.** Before changing the model or prompt, run a fixed set of portfolio/market snapshots through the digest and score:
- **rule-based:** every number appears in the facts, tickers are in the right sector, and the gain/loss direction is correct
- **optional LLM judge:** clarity and tone

FinSTR already has the guards, so the harness mainly formalises them into a regression test with saved cases and a pass rate. Run it in CI on changes to `digest.py`.

## 4. Static search index (TF-IDF / BM25): low priority

FinSTR already has predictive ticker search on every ticker box. A full-text index would only matter for searching news headlines or filing text. If that's ever wanted, use an existing small library (MiniSearch or Lunr) rather than writing an engine. Not worth building now.
