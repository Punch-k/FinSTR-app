// node app/broker.test.js : the paper broker's rules
const assert = require("assert");
const B = require("./broker.js");
let n = 0;
const test = (name, fn) => { fn(); n++; console.log("ok -", name); };
const T0 = 1_800_000_000;                       // a price update time (s)
const ticks = (snaps) => ({ tickers: ["AAPL", "XOM"], snaps });
const px = { AAPL: 200, XOM: 100 }, priceOf = (t) => px[t];

test("a new account starts with $100,000 cash", () => {
  const a = B.newAccount(T0 * 1000, 500);
  assert.strictEqual(a.cash, 100000); assert.strictEqual(B.value(a, priceOf).total, 100000);
});

test("an order fills at the NEXT in-session update, not the price on screen", () => {
  const a = B.newAccount(T0 * 1000, 500); a.seenAsOf = T0;
  const r = B.placeOrder(a, { tk: "AAPL", side: "buy", mode: "usd", amt: 1000 }, priceOf, T0 * 1000 + 5000);
  assert.ok(r.ok);
  const f = B.processFills(a, ticks([{ t: T0, s: 1, p: [200, 100] }, { t: T0 + 3600, s: 0, p: [150, 100] }, { t: T0 + 7200, s: 1, p: [250, 100] }]), 0);
  assert.strictEqual(f.length, 1); assert.strictEqual(f[0].fill.px, 250);       // skips the night update (s=0)
  assert.strictEqual(a.cash, 99000); assert.ok(Math.abs(a.positions.AAPL.sh - 4) < 1e-9);
});

test("an order with no later update stays pending", () => {
  const a = B.newAccount(T0 * 1000); a.seenAsOf = T0;
  B.placeOrder(a, { tk: "AAPL", side: "buy", mode: "sh", amt: 1 }, priceOf, T0 * 1000 + 1);
  assert.strictEqual(B.processFills(a, ticks([{ t: T0, s: 1, p: [200, 100] }]), 0).length, 0);
  assert.strictEqual(a.orders[0].status, "pending");
});

test("a device clock set back cannot place an order before the newest price seen", () => {
  const a = B.newAccount(T0 * 1000); a.seenAsOf = T0 + 7200;
  const r = B.placeOrder(a, { tk: "AAPL", side: "buy", mode: "sh", amt: 1 }, priceOf, (T0 - 99999) * 1000);
  assert.ok(r.order.t > (T0 + 7200) * 1000);
  B.processFills(a, ticks([{ t: T0 + 3600, s: 1, p: [1, 100] }]), 0);
  assert.strictEqual(a.orders[0].status, "pending");                           // the cheap old price is not used
});

test("buying power counts pending buys; over-spending is refused", () => {
  const a = B.newAccount(T0 * 1000);
  assert.ok(B.placeOrder(a, { tk: "AAPL", side: "buy", mode: "usd", amt: 90000 }, priceOf, 1).ok);
  const r = B.placeOrder(a, { tk: "XOM", side: "buy", mode: "usd", amt: 20000 }, priceOf, 2);
  assert.ok(!r.ok && /buying power/.test(r.error));
});

test("a dollar buy that the fill price makes too dear is rejected; a share buy is part filled", () => {
  const a = B.newAccount(T0 * 1000); a.seenAsOf = T0;
  B.placeOrder(a, { tk: "XOM", side: "buy", mode: "sh", amt: 1000 }, priceOf, T0 * 1000 + 1);   // $100,000 at $100
  B.processFills(a, ticks([{ t: T0 + 60, s: 1, p: [200, 125] }]), 0);
  const o = a.orders[0];
  assert.strictEqual(o.status, "filled"); assert.ok(Math.abs(o.fill.sh - 800) < 1e-6); assert.ok(a.cash < 0.01);
});

test("sells use average cost and book realized P&L; selling all closes the position", () => {
  const a = B.newAccount(T0 * 1000); a.seenAsOf = T0;
  B.placeOrder(a, { tk: "XOM", side: "buy", mode: "sh", amt: 10 }, priceOf, T0 * 1000 + 1);
  B.processFills(a, ticks([{ t: T0 + 60, s: 1, p: [200, 100] }]), 0);
  a.seenAsOf = T0 + 60;
  assert.ok(!B.placeOrder(a, { tk: "XOM", side: "sell", mode: "sh", amt: 11 }, priceOf, T0 * 1000 + 70_000).ok);
  B.placeOrder(a, { tk: "XOM", side: "sell", mode: "sh", amt: 10 }, priceOf, T0 * 1000 + 70_000);
  B.processFills(a, ticks([{ t: T0 + 60, s: 1, p: [200, 100] }, { t: T0 + 3600, s: 1, p: [200, 110] }]), 0);
  const s = a.orders[1];
  assert.strictEqual(s.fill.pnl, 100); assert.ok(!a.positions.XOM); assert.strictEqual(a.cash, 100100);
});

test("a dividend is paid once, only for a position opened before the ex-date", () => {
  const a = B.newAccount(T0 * 1000);
  a.positions.XOM = { sh: 100, cost: 10000, opened: Date.parse("2026-11-01") / 1000 };
  a.positions.AAPL = { sh: 10, cost: 2000, opened: Date.parse("2026-11-20") / 1000 };
  const q = { XOM: { divRate: 4, exDividendDate: "2026-11-15" }, AAPL: { divRate: 1, exDividendDate: "2026-11-15" } };
  const cash0 = a.cash;
  assert.strictEqual(B.processDividends(a, (t) => q[t], "2026-11-20", 1).length, 1);
  assert.strictEqual(a.cash, cash0 + 100);
  assert.strictEqual(B.processDividends(a, (t) => q[t], "2026-11-21", 2).length, 0);
});

test("cancelling frees the cash", () => {
  const a = B.newAccount(T0 * 1000);
  const r = B.placeOrder(a, { tk: "AAPL", side: "buy", mode: "usd", amt: 100000 }, priceOf, 1);
  assert.strictEqual(B.buyingPower(a, priceOf), 0);
  B.cancelOrder(a, r.order.id, 2); assert.strictEqual(B.buyingPower(a, priceOf), 100000);
});

test("a 4-for-1 split multiplies shares, keeps cost, and scales pending share orders", () => {
  const a = B.newAccount(T0 * 1000), day = 864e5;
  a.positions.NVDA = { sh: 10, cost: 8000, opened: T0, lastPx: 800, lastAt: 0 };
  a.orders.push({ id: "o1", t: 1, tk: "NVDA", side: "sell", mode: "sh", amt: 5, status: "pending" });
  const sp = B.processSplits(a, () => ({ price: 202, changePercent: 1, perfW: 1 }), 2 * day);
  assert.strictEqual(sp.length, 1); assert.strictEqual(sp[0].ratio, 4);
  assert.strictEqual(a.positions.NVDA.sh, 40); assert.strictEqual(a.positions.NVDA.cost, 8000); assert.strictEqual(a.orders[0].amt, 20);
  assert.strictEqual(B.processSplits(a, () => ({ price: 203, changePercent: 0.5, perfW: 1.5 }), 3 * day).length, 0);   // only once
});

test("a real 50% crash is not taken for a 2-for-1 split", () => {
  const a = B.newAccount(T0 * 1000), day = 864e5;
  a.positions.XYZ = { sh: 10, cost: 1000, opened: T0, lastPx: 100, lastAt: 0 };
  assert.strictEqual(B.processSplits(a, () => ({ price: 50, changePercent: -50, perfW: -50 }), 0.5 * day).length, 0);
  assert.strictEqual(a.positions.XYZ.sh, 10);
});

test("a 1-for-10 reverse split divides shares", () => {
  const a = B.newAccount(T0 * 1000), day = 864e5;
  a.positions.ABC = { sh: 100, cost: 500, opened: T0, lastPx: 5, lastAt: 0 };
  const sp = B.processSplits(a, () => ({ price: 49.5, changePercent: -1, perfM: -1 }), 10 * day);
  assert.strictEqual(sp[0].ratio, 0.1); assert.strictEqual(a.positions.ABC.sh, 10);
});

console.log(n + " broker tests passed");
