# FinSTR — Stock Screener & Portfolio Manager

### [🌐 Live Demo (GitHub Pages)](https://punch-k.github.io/FinSTR-app/)

> **Note:** The live demo has no server, but it isn't static-only either — `.github/workflows/update-data.yml` runs on a 6-hour schedule, pulls fresh fundamentals + news for all 126 tickers via `scripts/fetch_data.py`, and commits `data/screener.json` back to the repo. The frontend fetches that file when no local Flask backend is present. Run the Flask backend locally (see setup below) for true real-time data instead.

---

### FEATURES

**Screener** (`/api/screener` locally, `data/screener.json` on GitHub Pages)
- 126 large-cap stocks across all 11 GICS sectors with fundamentals pulled from Yahoo Finance via `yfinance`
- Filters: Sector, Industry, Market Cap, P/E, PEG, Dividend Yield, ROE, Profit Margin, Beta, 50D MA
- Signals: Top Gainers / Losers, Unusual Volume, Above/Below 50D MA, New High/Low
- Sort by any column · 6 column view presets (Overview, Valuation, Financial, Performance, Technical, Custom)
- Per-ticker news (top 3 headlines) bundled into the same snapshot, sourced from Yahoo Finance's own ticker-scoped news feed
- Locally: data cached in SQLite for 6 hours. On GitHub Pages: refreshed by the scheduled Action instead

**Maps**
- Treemap and bubble chart heatmap grouped by sector/industry
- Color-coded by % change · size = market cap
- Click any tile to open the stock detail panel

**Stock Detail Modal**
- Buy/Hold/Sell scoring with DCF fair-value estimate
- Interactive growth & discount rate sliders
- 5-year investment projection table
- Live price fetch from Yahoo Finance (via backend) or Alpha Vantage (demo key fallback)

**Portfolio Manager** (Portfolio — runs on same Flask app)
- Full user auth, lot tracking, sell lot tracking, P&L calculations
- Available at `/portfolio/home`

---

### LOCAL SETUP

```bash
# 1. Clone the repo
git clone https://github.com/Punch-k/FinSTR-app.git
cd FinSTR-app

# 2. Install dependencies
pip install flask flask-restful passlib yahoo_fin yfinance yagmail lxml

# 3. Run the app
python app.py

# 4. Open in browser
#    Screener:  http://localhost:1817/
#    Portfolio: http://localhost:1817/portfolio/home
```

On first run, `/api/screener` fetches live data for all 126 tickers in parallel (may take ~30–60s). Subsequent calls use the 6-hour SQLite cache.

To regenerate the static snapshot used by GitHub Pages yourself:

```bash
python scripts/fetch_data.py
# writes data/screener.json and data/meta.json
```

---

### FILE STRUCTURE

| File | Purpose |
|---|---|
| `app.py` | Flask app — screener API + Portfolio portfolio API + serves index.html |
| `index.html` | FinSTR frontend — tries `/api/screener`, then `data/screener.json`, then a hardcoded seed as last resort |
| `scripts/tickers.py` | Shared 126-ticker universe used by both `app.py` and `scripts/fetch_data.py` |
| `scripts/fetch_data.py` | Standalone fetch script (no Flask/SQLite) that writes `data/screener.json` for GitHub Pages |
| `.github/workflows/update-data.yml` | Runs `fetch_data.py` every 6 hours and commits the refreshed JSON |
| `database/Portfolio.db` | SQLite database (users, holdings, stock cache) |
| `database/create.sql` | Schema definition |
| `templates/` | Jinja2 HTML pages for the Portfolio portfolio section |
| `static/` | CSS and JS for the Portfolio portfolio section |
| `quant/` | Quant Desk — Kronos forecast -> skfolio allocation -> NautilusTrader paper-fill simulation. See `QUANT_DESK.md` |
| `database/quant.db` | Public, model-derived Quant Desk state (forecasts/allocation/paper account) — committed, unlike `Portfolio.db` |
| `data/quant_snapshot.json` | Static Quant Desk snapshot for GitHub Pages, refreshed every 6 hours alongside `data/screener.json` |
| `tests/test_quant.py` | pytest suite for `quant/` — the first automated tests in this repo |

---

### API ENDPOINTS

| Endpoint | Method | Description |
|---|---|---|
| `/api/screener` | GET | Returns JSON array of all 74 stocks with fundamentals |
| `/api/price?ticker=AAPL` | GET | Returns current live price for a ticker |
| `/portfolio/user` | GET/POST/PATCH/DELETE | User account management |
| `/portfolio/user/lots` | GET/POST/PATCH/DELETE | Buy lot management |
| `/portfolio/user/sell-lots` | GET/POST/PATCH/DELETE | Sell lot management |
| `/portfolio/user/holdings` | GET | Aggregated portfolio holdings with P&L |
| `/api/quant/forecast/<ticker>` | GET | Latest Kronos forecast for a ticker (public, read-only) |
| `/api/quant/allocation` | GET | Latest target vs. current portfolio weights |
| `/api/quant/paper/pnl` | GET | Paper (simulated) account equity, history, open positions |
| `/api/quant/scoreboard` | GET | Public forecast-accuracy scoreboard (direction accuracy vs. realized outcomes) |

---

<div align="center">
  <br>
  <h2>Screener Demo</h2>
  <img src="demos/Holdings.gif" alt="Holdings">
</div>
