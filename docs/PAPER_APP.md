# FinSTR Paper: the phone practice-trading app

Live at **https://punch-k.github.io/FinSTR-app/app/**. A $100,000 paper account on FinSTR's S&P 500 data, built for
320-430 px phones and installable on Android (Chrome's install prompt) and iPhone (Share > Add to Home Screen).
First released 2026-12-13 (e458bf0); install fix bed0d62.

## Kept apart from the desktop site
The app and the FinSTR site must never affect each other.
- The app only **reads** the public `data/` files. It writes only its own localStorage keys (`fsp_account_v1`,
  `fsp_watch_v1`, `fsp_ui_v1`) and caches named `fsp-*`. Its service worker is scoped to `/app/` and clears only `fsp-*` caches.
- It never reads or writes the site's portfolio, watchlist, theme or Supabase sign-in. There is no sync yet: that needs
  its own table (for example `paper_accounts`), because the site rewrites its whole `portfolios` row on every sync.
- The site's `index.html` carries only phone-only (600 px and below) additions: the "Get App" strip and the full-width
  Markets / Analytics menu rows. Nothing changes above 600 px.

## Layout (Finviz-style; SCOPSim webapp rules)
Home (index + macro tiles, account strip, 10 signal tables) · Maps (S&P 500 treemap by sector, 1D / 1W / 1M / YTD,
tap a sector to zoom) · Screener (sector, size, 8 filters; Overview / Valuation / Returns / Technical columns; tap to
sort) · Portfolio (value, chart vs the same money in the S&P 500 with a drag crosshair, Holdings / Orders / History) ·
Watchlist. Stock sheet: chart, 28-figure snapshot grid, factor bars, Buy / Sell docked at the bottom.
Rules: 8 px between stacked boxes, 4 px between tiles, 31 px fields (16 px text on iPhone so tapping does not zoom),
pills for switches and chips, 8 px button corners, 44 px touch rows, Iconoir icons (MIT, `app/icons.js`) at stroke 1,
title-case headings, close X top right on every sheet.

## Trading rules (`app/broker.js`, tests in `app/broker.test.js`)
- An order fills at the **first regular-session price update after it was placed** (`data/ticks.json`), never at the
  price on screen, even if the app is closed by then (7 days of updates are kept). Night or holiday rebuilds are skipped.
- Before placing, the app fetches the newest prices; the order is stamped no earlier than that update, so a phone clock
  set back cannot reach an older price. Offline, it will not place an order.
- Pending buys hold their cash and pending sells hold their shares. If the price rises and cash runs short, a share
  order fills what the cash covers; a dollar order is not filled.
- Dividends: estimated as a quarter of the annual rate on the ex-date, once, only for stock bought before it.
- Splits: shares are adjusted, cost kept. A jump counts as a split only if it matches a split ratio after removing the
  stock's own split-adjusted move over the same days, so a real crash is never taken for a split.
- Realized P&L uses average cost. The benchmark is the same $100,000 in SPY from the account's first day.

## Testing
- `node app/broker.test.js`: trading rules (12 tests).
- `node tools/app_smoke.js`: every tab and sheet in a Node fake page, a buy -> fill -> sell cycle, desktop storage unchanged.
- `python tools/app_shots.py OUTDIR` (with `python -m http.server 8765 --bind 127.0.0.1` running): screenshots at
  320/360/390/430 px with an overflow check.

## Next
- Owner's phone review (screenshots), then fixes.
- Cross-device sync on its own Supabase table; a leaderboard would need server-side replay of trades.
