/* FinSTR paper broker: a $100,000 practice account. Pure logic, no DOM (tested in tests/broker.test.js).
 *
 * Fill rule: an order fills at the price of the first FinSTR price update made AFTER the order was placed,
 * during a regular session (ticks.json, s=1). Never at the price the player saw, so news read elsewhere
 * cannot be traded against a stale FinSTR price.
 */
(function (root) {
  "use strict";
  const START_CASH = 100000;
  const r2 = (v) => Math.round(v * 100) / 100;
  const r6 = (v) => Math.round(v * 1e6) / 1e6;
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  function newAccount(now, spyPrice) {
    return { v: 1, created: now, startCash: START_CASH, cash: START_CASH, positions: {}, orders: [], divs: [],
             equity: [], spyStart: spyPrice || null, seenAsOf: 0, updatedAt: now };
  }

  // shares and cash already promised to pending orders
  function reserved(acc, priceOf) {
    let cash = 0; const sh = {};
    for (const o of acc.orders) {
      if (o.status !== "pending") continue;
      if (o.side === "buy") cash += o.mode === "usd" ? o.amt : o.amt * (priceOf(o.tk) || 0);
      else sh[o.tk] = (sh[o.tk] || 0) + (o.mode === "sh" ? o.amt : o.amt / (priceOf(o.tk) || Infinity));
    }
    return { cash, sh };
  }
  function buyingPower(acc, priceOf) { return Math.max(0, acc.cash - reserved(acc, priceOf).cash); }
  function freeShares(acc, tk, priceOf) {
    const held = (acc.positions[tk] || {}).sh || 0;
    return Math.max(0, held - (reserved(acc, priceOf).sh[tk] || 0));
  }

  // returns {ok, error, order}. now: ms; the order time is never earlier than the newest price the app has seen
  function placeOrder(acc, { tk, side, mode, amt }, priceOf, now) {
    amt = Number(amt);
    if (!tk || !(amt > 0)) return { ok: false, error: "Enter an amount above zero." };
    if (side !== "buy" && side !== "sell") return { ok: false, error: "Pick Buy or Sell." };
    if (mode !== "usd" && mode !== "sh") return { ok: false, error: "Pick dollars or shares." };
    const px = priceOf(tk);
    if (!(px > 0)) return { ok: false, error: "No price for " + tk + " yet." };
    if (side === "buy") {
      const cost = mode === "usd" ? amt : amt * px;
      if (cost < 1) return { ok: false, error: "The smallest order is $1." };
      const bp = buyingPower(acc, priceOf);
      if (cost > bp + 1e-9) return { ok: false, error: "Not enough buying power: $" + r2(bp).toLocaleString("en-US", { minimumFractionDigits: 2 }) + " available." };
    } else {
      const want = mode === "sh" ? amt : amt / px, free = freeShares(acc, tk, priceOf);
      if (free <= 0) return { ok: false, error: "You hold no free shares of " + tk + "." };
      if (want > free + 1e-6) return { ok: false, error: "You can sell up to " + r6(free) + " shares." };
    }
    const t = Math.max(now, (acc.seenAsOf || 0) * 1000 + 1);
    const order = { id: uid(), t, tk, side, mode, amt: mode === "sh" ? r6(amt) : r2(amt), status: "pending" };
    acc.orders.push(order); acc.updatedAt = now;
    return { ok: true, order };
  }

  function cancelOrder(acc, id, now) {
    const o = acc.orders.find((x) => x.id === id);
    if (!o || o.status !== "pending") return false;
    o.status = "cancelled"; o.closedAt = now; acc.updatedAt = now; return true;
  }

  // ticks: {tickers:[...], snaps:[{t (s), s (0|1), p:[...]}]}. Fills every pending order it can; returns the fills.
  function processFills(acc, ticks, now) {
    if (!ticks || !ticks.snaps || !ticks.snaps.length) return [];
    const idx = new Map(ticks.tickers.map((t, i) => [t, i]));
    const snaps = ticks.snaps.filter((s) => s.s).sort((a, b) => a.t - b.t);
    const done = [];
    const pend = acc.orders.filter((o) => o.status === "pending").sort((a, b) => a.t - b.t);
    for (const o of pend) {
      const i = idx.get(o.tk);
      if (i == null) continue;
      const snap = snaps.find((s) => s.t * 1000 > o.t && s.p[i] > 0);
      if (!snap) continue;
      const px = snap.p[i], pos = acc.positions[o.tk] || { sh: 0, cost: 0, opened: snap.t };
      let sh = o.mode === "sh" ? o.amt : o.amt / px;
      if (o.side === "buy") {
        let usd = sh * px;
        if (usd > acc.cash + 1e-9) {           // the price moved: fill what the cash covers, or reject
          if (o.mode === "usd" || acc.cash < 1) { o.status = "rejected"; o.note = "Not enough cash at the fill price."; o.closedAt = snap.t * 1000; continue; }
          sh = acc.cash / px; usd = acc.cash; o.note = "Part filled: cash ran out at the fill price.";
        }
        sh = r6(sh); usd = r2(sh * px);
        acc.cash = r2(acc.cash - usd);
        if (!pos.sh) pos.opened = snap.t;
        pos.sh = r6(pos.sh + sh); pos.cost = r2(pos.cost + usd);
        if (!pos.lastPx) { pos.lastPx = px; pos.lastAt = snap.t * 1000; }   // split check baseline (see processSplits)
        acc.positions[o.tk] = pos;
        Object.assign(o, { status: "filled", fill: { px, sh, usd, t: snap.t } });
      } else {
        sh = Math.min(sh, pos.sh);
        if (!(sh > 0)) { o.status = "rejected"; o.note = "No shares left to sell."; o.closedAt = snap.t * 1000; continue; }
        if (pos.sh - sh < 1e-6) sh = pos.sh;   // selling (nearly) all: close the position exactly
        const avg = pos.cost / pos.sh, usd = r2(sh * px), basis = r2(avg * sh);
        acc.cash = r2(acc.cash + usd);
        pos.sh = r6(pos.sh - sh); pos.cost = r2(pos.cost - basis);
        if (pos.sh <= 1e-6) delete acc.positions[o.tk]; else acc.positions[o.tk] = pos;
        Object.assign(o, { status: "filled", fill: { px, sh: r6(sh), usd, t: snap.t, pnl: r2(usd - basis) } });
      }
      done.push(o);
    }
    if (done.length) acc.updatedAt = now;
    return done;
  }

  // estimated dividends: on or after the ex-date, a position opened before it is paid one quarter of the annual rate
  function processDividends(acc, quoteOf, todayISO, now) {
    const paid = [];
    for (const tk of Object.keys(acc.positions)) {
      const q = quoteOf(tk), pos = acc.positions[tk];
      if (!q || !(q.divRate > 0) || !q.exDividendDate) continue;
      const exd = q.exDividendDate;
      if (exd > todayISO) continue;
      const opened = new Date(pos.opened * 1000).toISOString().slice(0, 10);
      if (opened >= exd) continue;
      if (acc.divs.some((d) => d.tk === tk && d.exd === exd)) continue;
      const amt = r2(pos.sh * q.divRate / 4);
      if (amt <= 0) continue;
      acc.cash = r2(acc.cash + amt);
      const d = { id: uid(), tk, exd, amt, sh: pos.sh, t: now };
      acc.divs.push(d); paid.push(d);
    }
    if (paid.length) acc.updatedAt = now;
    return paid;
  }

  // Stock splits. Prices are split-adjusted at the source, so a held position would show a fake 50% loss on a 2-for-1.
  // Each position remembers the last price seen. A split is a jump whose size matches a split ratio AFTER removing the
  // stock's own split-adjusted move over the same days (a real crash moves that too, so it is never taken for a split).
  const RATIOS = [1.5, 2, 3, 4, 5, 6, 8, 10, 15, 20, 25, 30, 40, 50];
  function processSplits(acc, quoteOf, now) {
    const done = [];
    acc.splits = acc.splits || [];
    for (const [tk, pos] of Object.entries(acc.positions)) {
      const q = quoteOf(tk), px = q && q.price;
      if (!(px > 0)) continue;
      if (!(pos.lastPx > 0)) { pos.lastPx = px; pos.lastAt = now; continue; }
      const days = (now - (pos.lastAt || now)) / 864e5;
      const perf = days <= 1 ? q.changePercent : days <= 7 ? q.perfW : days <= 31 ? q.perfM : days <= 92 ? q.perfQ : q.perfY;
      if (perf == null || !isFinite(perf)) continue;          // cannot tell yet: keep the old baseline and look again later
      const k = pos.lastPx / px * (1 + perf / 100);           // about 1 with no split; N for N-for-1, 1/N for a 1-for-N
      let ratio = null;
      for (const n of RATIOS) { if (Math.abs(k / n - 1) < 0.06) ratio = n; else if (Math.abs(k * n - 1) < 0.06) ratio = 1 / n; }
      if (ratio) {
        pos.sh = r6(pos.sh * ratio);                           // cost stays: same money, more (or fewer) shares
        acc.orders.forEach((o) => { if (o.status === "pending" && o.tk === tk && o.mode === "sh") o.amt = r6(o.amt * ratio); });
        const sp = { id: uid(), tk, ratio, sh: pos.sh, t: now };
        acc.splits.push(sp); done.push(sp); acc.updatedAt = now;
      }
      pos.lastPx = px; pos.lastAt = now;
    }
    return done;
  }

  function value(acc, priceOf) {
    let mv = 0;
    for (const [tk, p] of Object.entries(acc.positions)) mv += p.sh * (priceOf(tk) || p.cost / p.sh);
    return { cash: acc.cash, invested: r2(mv), total: r2(acc.cash + mv) };
  }

  // one point per price update the app has seen: [t (s), account value, S&P 500 (SPY) price]
  function recordEquity(acc, asOf, total, spy) {
    const last = acc.equity[acc.equity.length - 1];
    if (last && last[0] >= asOf) { if (last[0] === asOf) { last[1] = total; last[2] = spy; } return; }
    acc.equity.push([asOf, total, spy || null]);
    if (acc.equity.length > 2000) acc.equity.splice(0, acc.equity.length - 2000);
    if (asOf > (acc.seenAsOf || 0)) acc.seenAsOf = asOf;
  }

  const api = { START_CASH, newAccount, placeOrder, cancelOrder, processFills, processDividends, processSplits, value, recordEquity,
                buyingPower, freeShares, reserved };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Broker = api;
})(typeof window !== "undefined" ? window : globalThis);
