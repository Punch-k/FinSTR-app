/* FinSTR Paper: a phone-first $100,000 practice account on FinSTR's S&P 500 data.
 * Kept apart from the FinSTR desktop site: it only READS the site's public data files (../data/), and keeps
 * everything it writes under its own keys (fsp_*) and its own service-worker cache (fsp-*). It never reads or
 * writes the desktop's portfolio, watchlist, theme or sign-in, so neither can change the other.
 * Data: quotes.json (compact quotes), market.json (index tiles), ticks.json (price updates, for fills),
 * quote/<T>.json (history, on the stock sheet). Trading rules: broker.js. */
(function(){
"use strict";
const DATA = '../data/', ACC_KEY = 'fsp_account_v1', WL_KEY = 'fsp_watch_v1', UI_KEY = 'fsp_ui_v1';
const SLOTS = [630, 690, 750, 810, 870, 930, 980];      // FinSTR price updates, minutes after midnight ET (10:30 ... 15:30, 16:20)
const SEC_SHORT = {'Communication Services':'Communication','Consumer Discretionary':'Cons. Discretionary','Consumer Staples':'Cons. Staples',
  'Information Technology':'Technology','Health Care':'Health Care','Real Estate':'Real Estate'};
const SEC_COL = ['#4f8cff','#f47230','#00b894','#f2a600','#ee7fac','#6a4ce2','#17becf','#9e9d24','#b5179e','#7fb800','#b8692a'];
const FACT = {trend:'Trend',momentum:'Momentum',value:'Value',quality:'Quality',growth:'Growth',risk:'Low Risk'};
const MACRO = [['^VIX','VIX'],['^TNX','10Y'],['GC=F','Gold'],['CL=F','Oil'],['BTC-USD','Bitcoin']];

const $ = (s, el=document) => el.querySelector(s);
const esc = (s) => String(s==null?'':s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ok = (v) => v!=null && isFinite(v);
const money = (v, d=2) => !ok(v) ? '—' : (v<0?'-$':'$') + Math.abs(v).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
const smoney = (v) => !ok(v) ? '—' : (v>=0?'+':'') + money(v);
const pct = (v, d=2) => !ok(v) ? '—' : (v>0?'+':'') + v.toFixed(d) + '%';
const num = (v, d=1) => !ok(v) ? '—' : v.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
const cls = (v) => !ok(v) || v===0 ? '' : v>0 ? 'pos' : 'neg';
const shares = (v) => (+v).toLocaleString('en-US',{maximumFractionDigits: v<10?4:2});
const big = (v) => !ok(v)||!v ? '—' : v>=1e12 ? '$'+(v/1e12).toFixed(2)+'T' : v>=1e9 ? '$'+(v/1e9).toFixed(1)+'B' : '$'+(v/1e6).toFixed(0)+'M';
const vol = (m) => !ok(m) ? '—' : m>=1 ? m.toFixed(m>=100?0:1)+'M' : Math.round(m*1000)+'K';      // volumes arrive in millions of shares
const sec = (s) => SEC_SHORT[s] || s || '—';
const icon = (n) => `<svg viewBox="0 0 24 24" fill="none" stroke-width="1" aria-hidden="true">${(window.ICONS||{})[n]||''}</svg>`;
const ic = (n) => `<span class="ic">${icon(n)}</span>`;

let Q = {}, QL = [], MARKET = [], asOf = 0, qSession = 1, qDate = null, acc = null, watch = new Set();
const ui = Object.assign({tab:'home', sig:'gainers', sigN:10, view:'overview', sort:{k:'marketCapRaw', d:-1}, f:{}, shown:50,
  mapP:'d', mapSec:'', pseg:'holdings', range:'6M', histN:20}, load(UI_KEY, {}));
ui.shown = 50; ui.sigN = 10; ui.histN = 20;
const HIST = {};
let installEvt = null;

// ---------- time (New York) ----------
const ETF = new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour12:false,weekday:'short',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
function etParts(ms){ const o={}; ETF.formatToParts(new Date(ms)).forEach(p=>o[p.type]=p.value); return {wd:o.weekday, date:`${o.year}-${o.month}-${o.day}`, min:(+o.hour%24)*60 + +o.minute}; }
const etTime = (ms) => new Date(ms).toLocaleTimeString('en-US',{timeZone:'America/New_York',hour:'numeric',minute:'2-digit'}) + ' ET';
const etDay = (ms) => new Date(ms).toLocaleDateString('en-US',{timeZone:'America/New_York',weekday:'short',month:'short',day:'numeric'});
const sameDay = (ms) => etParts(ms).date === etParts(Date.now()).date;
function nextUpdate(fromMs){
  const step = 10*60000; let t = Math.ceil(fromMs/step)*step;
  for(let i=0;i<6*24*6;i++, t+=step){ const p = etParts(t); if(p.wd!=='Sat' && p.wd!=='Sun' && SLOTS.includes(p.min)) return t; }
  return null;
}
function nextAt(){ const t = nextUpdate(Math.max(Date.now(), asOf*1000 + 60000)); return t ? etTime(t) + (sameDay(t) ? '' : ' ' + etDay(t)) : 'the next update'; }
// built in-session: the time of that update; built after hours or on a holiday: the close of the last trading day
const pricesAt = () => !qSession && qDate
  ? 'Close · ' + new Date(qDate+'T12:00').toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'})
  : 'Prices ' + etTime(asOf*1000) + (sameDay(asOf*1000) ? '' : ' · ' + etDay(asOf*1000));
const lastAt = () => !qSession && qDate ? pricesAt().replace('Close · ', 'close ') : etTime(asOf*1000);

// ---------- storage (this app's own keys only) ----------
function load(k, d){ try{ const v = JSON.parse(localStorage.getItem(k)); return v==null ? d : v; }catch(e){ return d; } }
const put = (k, v) => { try{ localStorage.setItem(k, JSON.stringify(v)); }catch(e){} };
const saveAcc = () => put(ACC_KEY, acc);
const saveWatch = () => put(WL_KEY, [...watch]);
const saveUI = () => put(UI_KEY, {tab:ui.tab, sig:ui.sig, view:ui.view, sort:ui.sort, f:ui.f, mapP:ui.mapP, mapSec:ui.mapSec, pseg:ui.pseg, range:ui.range});
const priceOf = (t) => Q[t] ? Q[t].price : null;
const mkt = (s) => MARKET.find(m=>m.symbol===s);
const spyNow = () => { const s = mkt('SPY'); return s ? s.last : null; };
function toast(msg){ const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(()=>t.hidden=true, 3800); }

// ---------- data ----------
async function getJSON(name){ const r = await fetch(DATA + name, {cache:'no-cache'}); if(!r.ok) throw new Error(name + ' ' + r.status); return r.json(); }
async function loadData(){
  const [q, m] = await Promise.all([getJSON('quotes.json'), getJSON('market.json').catch(()=>[])]);
  const S = q.sectors || [], I = q.industries || [];       // sector and industry arrive as indexes into these lists
  QL = q.rows.map(r => { const o = {}; q.fields.forEach((f,i)=>o[f]=r[i]); o.factors = Object.fromEntries(q.factors.map((k,i)=>[k, (o.factors||[])[i]]));
    if(typeof o.sector==='number') o.sector = S[o.sector]; if(typeof o.industry==='number') o.industry = I[o.industry]; return o; });
  Q = Object.fromEntries(QL.map(o=>[o.ticker,o])); MARKET = m || []; asOf = q.asOf;
  qSession = q.session === 0 ? 0 : 1; qDate = q.priceDate || null;
}
async function settle(){
  if(!acc) return;
  if(acc.orders.some(o=>o.status==='pending')){
    try{
      const fills = Broker.processFills(acc, await getJSON('ticks.json'), Date.now());
      fills.forEach(o => toast(`${o.side==='buy'?'Bought':'Sold'} ${shares(o.fill.sh)} ${o.tk} at ${money(o.fill.px)}`));
      acc.orders.filter(o=>o.status==='rejected' && !o.seen).forEach(o=>{ o.seen = 1; toast(`${o.tk} order not filled: ${o.note}`); });
    }catch(e){ console.warn('fills', e); }
  }
  Broker.processSplits(acc, t=>Q[t], Date.now()).forEach(sp => toast(`${sp.tk} ${splitText(sp.ratio)}: you now hold ${shares(sp.sh)} shares, same cost.`));
  const divs = Broker.processDividends(acc, t=>Q[t], etParts(Date.now()).date, Date.now());
  if(divs.length) toast(`Dividend${divs.length>1?'s':''} received: ${divs.map(d=>`${d.tk} ${money(d.amt)}`).join(', ')}`);
  Broker.recordEquity(acc, asOf, Broker.value(acc, priceOf).total, spyNow());
  saveAcc();
}
const splitText = (r) => r>=1 ? `split ${r}-for-1` : `reverse split 1-for-${Math.round(1/r)}`;
function dayPnL(){       // a position opened on the latest price day is measured from its cost, not yesterday's close
  const today = etParts(asOf*1000).date; let d = 0;
  for(const [tk,p] of Object.entries(acc.positions)){ const q = Q[tk]; if(!q || !q.prevClose) continue;
    const base = etParts(p.opened*1000).date === today ? p.cost/p.sh : q.prevClose; d += p.sh*(q.price-base); }
  return d;
}

// ---------- shared pieces ----------
function spark(vals){
  const v = (vals||[]).filter(ok); if(v.length<2) return '';
  const w = 100, h = 18, lo = Math.min(...v), hi = Math.max(...v), d = hi-lo || 1, up = v[v.length-1] >= v[0];
  const pts = v.map((x,i)=>`${(i/(v.length-1)*w).toFixed(1)},${(h-1-(x-lo)/d*(h-2)).toFixed(1)}`).join(' ');
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="var(--${up?'pos':'neg'})" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>`;
}
const sigB = (s) => ok(s) ? `<span class="sig ${s>=80?'hi':s<20?'lo':''}" title="FinSTR Signal, 0-100">${Math.round(s)}</span>` : '';
const tkCell = (o, sub) => `<span><span class="tk">${esc(o.ticker)}${sigB(o.signal)}</span><span class="nm">${esc(sub!=null?sub:o.name)}</span></span>`;
const cell = (txt, c) => `<span class="num ${c||''}">${txt}</span>`;
function table(cols, rows, {head=true, cw=60, more=''}={}){
  return `<div class="tbl" style="--cols:${cols.length-1};--cw:${cw}px">${head?`<div class="tr th">${cols.map(c=>`<span>${c}</span>`).join('')}</div>`:''}${rows.join('')}${more}</div>`;
}

// line chart with a tap/drag crosshair (no end labels on phones; values show under the finger)
const CH = {}; let chN = 0;
function lineChart(series, {h=140, fmt=(v)=>money(v), dates=[]}={}){
  const W = 340, L = 2, R = 44, T = 8, B = 8, all = series.flatMap(s=>s.vals).filter(ok);
  if(all.length < 2) return '';
  let lo = Math.min(...all), hi = Math.max(...all); if(hi===lo){ hi+=1; lo-=1; } const pad = (hi-lo)*0.06; lo-=pad; hi+=pad;
  const n = Math.max(...series.map(s=>s.vals.length)), x = (i)=>L + (W-L-R)*(n<2?0:i/(n-1)), y = (v)=>T + (h-T-B)*(1-(v-lo)/(hi-lo));
  const id = 'c' + (++chN); CH[id] = {series, dates, fmt, n, x, y, W, h, L, R};
  let s = `<div class="chartbox"><svg class="chart" data-ch="${id}" viewBox="0 0 ${W} ${h}" role="img" aria-label="${esc(series.map(q=>q.label).join(' and '))}">`;
  [0,0.5,1].forEach(f=>{ const yy = T+(h-T-B)*f, v = hi-(hi-lo)*f;
    s += `<line x1="${L}" x2="${W-R}" y1="${yy}" y2="${yy}" stroke="var(--line)" stroke-width="1"/><text x="${W-R+4}" y="${yy+3.5}" font-size="10" fill="var(--dim)">${esc(fmt(v,true))}</text>`; });
  series.forEach(q=>{ const pts = q.vals.map((v,i)=>ok(v)?`${x(i).toFixed(1)},${y(v).toFixed(1)}`:null).filter(Boolean).join(' ');
    s += `<polyline points="${pts}" fill="none" stroke="${q.color}" stroke-width="2" stroke-linejoin="round" ${q.dash?'stroke-dasharray="4 3"':''}/>`; });
  return s + `<g class="cross"></g></svg><div class="tip" hidden></div></div>`;
}
function crosshair(svg, clientX){
  const c = CH[svg.dataset.ch]; if(!c) return;
  const r = svg.getBoundingClientRect(), fx = (clientX - r.left)/r.width*c.W;
  const i = Math.max(0, Math.min(c.n-1, Math.round((fx-c.L)/(c.W-c.L-c.R)*(c.n-1)))), xx = c.x(i);
  let g = `<line x1="${xx}" x2="${xx}" y1="0" y2="${c.h}" stroke="var(--dim)" stroke-width="1" stroke-dasharray="2 2"/>`;
  const lines = [];
  c.series.forEach(q=>{ const v = q.vals[i]; if(!ok(v)) return; g += `<circle cx="${xx}" cy="${c.y(v)}" r="3.5" fill="${q.color}" stroke="var(--bg)" stroke-width="1.5"/>`;
    lines.push(`<div><i style="display:inline-block;width:8px;height:2px;background:${q.color};vertical-align:middle;margin-right:4px"></i>${esc(q.label)} <b class="num">${esc(c.fmt(v))}</b></div>`); });
  svg.querySelector('.cross').innerHTML = g;
  const tip = svg.parentNode.querySelector('.tip'); tip.innerHTML = `<div class="dim">${esc(c.dates[i]||'')}</div>${lines.join('')}`; tip.hidden = false;
  const px = r.width * xx / c.W, tw = tip.offsetWidth; tip.style.left = Math.max(0, Math.min(r.width - tw, px - tw/2)) + 'px';
}
function crossOff(svg){ const g = svg.querySelector('.cross'); if(g) g.innerHTML = ''; const t = svg.parentNode.querySelector('.tip'); if(t) t.hidden = true; }
document.addEventListener('pointerdown', (e)=>{ const s = e.target.closest('svg.chart'); if(s) crosshair(s, e.clientX); });
document.addEventListener('pointermove', (e)=>{ const s = e.target.closest('svg.chart'); if(s) crosshair(s, e.clientX); });
document.addEventListener('pointerout', (e)=>{ const s = e.target.closest('svg.chart'); if(s && !s.contains(e.relatedTarget)) crossOff(s); });

// ---------- navigation ----------
function setTab(t){
  ui.tab = t; saveUI();
  document.querySelectorAll('.tabs button').forEach(b=>{ if(b.dataset.tab===t) b.setAttribute('aria-current','page'); else b.removeAttribute('aria-current'); });
  render(); window.scrollTo(0,0);
}
function render(){
  const m = $('#main');
  if(!QL.length){ m.innerHTML = `<p class="empty">Prices could not be loaded. Check your connection, then reopen the app.</p>`; return; }
  for(const k in CH) delete CH[k];
  m.innerHTML = ({home:viewHome, maps:viewMaps, screener:viewScreener, portfolio:viewPortfolio, watchlist:viewWatch}[ui.tab] || viewHome)();
  if(ui.tab==='maps') drawMap();
}

// ---------- Home: indices, macro, account, signal tables ----------
const SIGNALS = {
  gainers:   {label:'Top Gainers',        f:o=>ok(o.changePercent), s:(a,b)=>b.changePercent-a.changePercent},
  losers:    {label:'Top Losers',         f:o=>ok(o.changePercent), s:(a,b)=>a.changePercent-b.changePercent},
  newhigh:   {label:'New 52-Week High',   f:o=>ok(o.fromHigh52) && o.fromHigh52>=-1, s:(a,b)=>b.changePercent-a.changePercent},
  newlow:    {label:'New 52-Week Low',    f:o=>o.low52>0 && o.price<=o.low52*1.01, s:(a,b)=>a.changePercent-b.changePercent},
  overbought:{label:'Overbought (RSI)',   f:o=>o.rsi>70, s:(a,b)=>b.rsi-a.rsi, col:['RSI', o=>num(o.rsi)]},
  oversold:  {label:'Oversold (RSI)',     f:o=>ok(o.rsi) && o.rsi<30, s:(a,b)=>a.rsi-b.rsi, col:['RSI', o=>num(o.rsi)]},
  unusual:   {label:'Unusual Volume',     f:o=>o.relVol>=1.5, s:(a,b)=>b.relVol-a.relVol, col:['Rel Vol', o=>num(o.relVol,2)+'×']},
  active:    {label:'Most Active',        f:o=>o.volume>0, s:(a,b)=>b.volume*b.price-a.volume*a.price},
  earnings:  {label:'Earnings This Week', f:o=>{ if(!o.earningsDate) return false; const d = (Date.parse(o.earningsDate) - Date.parse(etParts(Date.now()).date))/864e5; return d>=0 && d<7; },
              s:(a,b)=>a.earningsDate.localeCompare(b.earningsDate) || (b.marketCapRaw||0)-(a.marketCapRaw||0), col:['Date', o=>esc(new Date(o.earningsDate+'T12:00').toLocaleDateString('en-US',{month:'short',day:'numeric'}))]},
  signal:    {label:'Top FinSTR Signal',  f:o=>ok(o.signal), s:(a,b)=>b.signal-a.signal||(b.marketCapRaw||0)-(a.marketCapRaw||0), col:['Signal', o=>esc(o.signalLabel||Math.round(o.signal))]},
};
function viewHome(){
  const tile = (m, label) => m ? `<div class="tile" title="${esc(m.label)} (${esc(m.symbol)})"><div class="l">${esc(label||m.label)}</div>
    <div class="v num">${m.symbol==='^TNX' ? num(m.last,2)+'%' : m.last>=1000 ? Math.round(m.last).toLocaleString('en-US') : num(m.last,2)}</div><div class="c num ${cls(m.change)}">${pct(m.change)}</div>${label?'':spark(m.spark)}</div>` : '';
  const v = Broker.value(acc, priceOf), day = dayPnL(), tot = v.total - acc.startCash;
  const S = SIGNALS[ui.sig] || SIGNALS.gainers, all = QL.filter(S.f).sort(S.s), rows = all.slice(0, ui.sigN);
  const last = S.col || ['Volume', o=>vol(o.volume)];
  return `
  <div class="hd"><h2>Market</h2><small>${esc(pricesAt())}</small></div>
  <div class="tiles">${['SPY','QQQ','DIA','IWM'].map(s=>tile(mkt(s))).join('')}</div>
  <div class="tiles t5">${MACRO.map(([s,l])=>tile(mkt(s), l)).join('')}</div>
  <button type="button" class="card acct" data-go="portfolio"><span class="grow"><span class="l">Practice Account</span><br><span class="v num">${money(v.total)}</span></span>
    <span class="r num"><span class="${cls(day)}">${smoney(day)} today</span><br><span class="${cls(tot)}">${pct(tot/acc.startCash*100)} total</span></span></button>
  <div class="hd"><h2>Signals</h2><select class="sel" id="sigSel" aria-label="Signal" style="max-width:64%">${Object.entries(SIGNALS).map(([k,s])=>`<option value="${k}" ${k===ui.sig?'selected':''}>${s.label}</option>`).join('')}</select></div>
  ${all.length ? table(['Ticker','Last','Change',last[0]], rows.map(o=>`<button type="button" class="tr" data-tk="${esc(o.ticker)}">${tkCell(o)}${cell(money(o.price))}${cell(pct(o.changePercent), cls(o.changePercent))}${cell(last[1](o))}</button>`),
      {more: all.length>ui.sigN ? `<button type="button" class="more" data-sigmore="1">Show ${Math.min(20, all.length-ui.sigN)} more of ${all.length}</button>` : ''})
    : `<div class="tbl"><p class="empty">No stock matches this signal at the latest prices.</p></div>`}
  <p class="note">FinSTR Signal (0-100) blends trend, momentum, value, quality, growth and low risk. It explains, it does not predict.</p>`;
}

// ---------- Maps: S&P 500 by sector, sized by market cap, coloured by performance ----------
const MAP_P = {d:['changePercent','1D',3], w:['perfW','1W',6], m:['perfM','1M',10], ytd:['perfYTD','YTD',30]};
const NEUT = [58,63,79], UP = [38,166,91], DN = [239,83,80];
function heat(v, sc){
  if(!ok(v)) return '#262a36';
  const t = Math.max(-1, Math.min(1, v/sc)), p = t>=0 ? UP : DN, a = Math.pow(Math.abs(t), 0.75);
  return `rgb(${NEUT.map((g,i)=>Math.round(g+(p[i]-g)*a)).join(',')})`;
}
function squarify(items, x, y, w, h){
  const out = [], total = items.reduce((a,b)=>a+b.v,0); if(!total || w<=0 || h<=0) return out;
  const k = w*h/total; let rest = items.map(it=>({it, a:it.v*k}));
  const worst = (row, side) => { let s=0, mx=0, mn=Infinity; row.forEach(q=>{ s+=q.a; mx=Math.max(mx,q.a); mn=Math.min(mn,q.a); }); return Math.max(side*side*mx/(s*s), s*s/(side*side*mn)); };
  while(rest.length){
    const side = Math.min(w,h); let i = 1;
    while(i < rest.length && worst(rest.slice(0,i+1), side) <= worst(rest.slice(0,i), side)) i++;
    const row = rest.slice(0,i), s = row.reduce((a,b)=>a+b.a,0);
    if(w >= h){ const cw = s/h; let yy = y; row.forEach(q=>{ const ch = q.a/cw; out.push(Object.assign({}, q.it, {x, y:yy, w:cw, h:ch})); yy += ch; }); x += cw; w -= cw; }
    else { const rh = s/w; let xx = x; row.forEach(q=>{ const cw = q.a/rh; out.push(Object.assign({}, q.it, {x:xx, y, w:cw, h:rh})); xx += cw; }); y += rh; h -= rh; }
    rest = rest.slice(i);
  }
  return out;
}
function viewMaps(){
  const secs = [...new Set(QL.map(o=>o.sector).filter(Boolean))].sort();
  const sc = MAP_P[ui.mapP][2], steps = [-1,-2/3,-1/3,0,1/3,2/3,1];
  return `
  <div class="hd"><h2>S&amp;P 500 Map</h2><small>${esc(pricesAt())}</small></div>
  <div class="grid3" style="grid-template-columns:minmax(0,1.25fr) minmax(0,1fr)">
    <div class="pills" role="group" aria-label="Period">${Object.entries(MAP_P).map(([k,p])=>`<button type="button" data-mapp="${k}" aria-pressed="${ui.mapP===k}">${p[1]}</button>`).join('')}</div>
    <select class="sel" id="mapSec" aria-label="Sector"><option value="">All Sectors</option>${secs.map(s=>`<option value="${esc(s)}" ${ui.mapSec===s?'selected':''}>${esc(sec(s))}</option>`).join('')}</select>
  </div>
  <div class="map" id="map" role="img" aria-label="Market map: tile size is market value, colour is ${MAP_P[ui.mapP][1]} change"></div>
  <div class="scale" aria-hidden="true">${steps.map(t=>`<span style="background:${heat(t*sc, sc)}">${t>0?'+':''}${Math.round(t*sc)}%</span>`).join('')}</div>
  <p class="note">Tile size is market value; colour is the ${MAP_P[ui.mapP][1]} change. Tap a tile for the stock, or a sector name to zoom in.</p>`;
}
function drawMap(){
  const box = $('#map'); if(!box) return;
  const W = Math.round(box.clientWidth), H = Math.max(340, Math.min(Math.round(W*1.6), innerHeight - 48 - 56 - 39 - 30 - 46 - 60));
  box.style.height = H + 'px';
  const [key, , sc] = MAP_P[ui.mapP];
  const groups = {};
  QL.forEach(o=>{ if(!(o.marketCapRaw>0) || !o.sector || (ui.mapSec && o.sector!==ui.mapSec)) return; (groups[o.sector] ||= []).push(o); });
  const secItems = Object.entries(groups).map(([s,list])=>({s, list:list.sort((a,b)=>b.marketCapRaw-a.marketCapRaw), v:list.reduce((a,o)=>a+o.marketCapRaw,0)})).sort((a,b)=>b.v-a.v);
  let svg = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;
  squarify(secItems, 0, 0, W, H).forEach(S=>{
    const head = S.h > 40 && S.w > 44 ? 13 : 0;
    svg += `<rect x="${S.x}" y="${S.y}" width="${S.w}" height="${S.h}" fill="#000"/>`;
    squarify(S.list.map(o=>({o, v:o.marketCapRaw})), S.x+1, S.y+1+head, S.w-2, S.h-2-head).forEach(t=>{
      const o = t.o, v = o[key];
      svg += `<rect data-tk="${esc(o.ticker)}" x="${(t.x+0.5).toFixed(1)}" y="${(t.y+0.5).toFixed(1)}" width="${Math.max(0,t.w-1).toFixed(1)}" height="${Math.max(0,t.h-1).toFixed(1)}" fill="${heat(v, sc)}"><title>${esc(o.ticker)} ${esc(pct(v))}</title></rect>`;
      const fs = Math.min(22, t.w/(o.ticker.length*0.66+0.6), t.h*0.42);
      if(fs >= 7.5){
        const two = t.h >= fs*2.7 && fs >= 9, cx = t.x + t.w/2, cy = t.y + t.h/2;
        svg += `<text x="${cx.toFixed(1)}" y="${(two ? cy - fs*0.42 : cy).toFixed(1)}" font-size="${fs.toFixed(1)}">${esc(o.ticker)}</text>`;
        if(two) svg += `<text x="${cx.toFixed(1)}" y="${(cy + fs*0.62).toFixed(1)}" font-size="${(fs*0.72).toFixed(1)}" font-weight="600">${esc(pct(v))}</text>`;
      }
    });
    if(head) svg += `<rect data-zoom="${esc(S.s)}" x="${S.x}" y="${S.y}" width="${S.w}" height="${head+1}" fill="#000"/><text class="sl" x="${S.x+4}" y="${S.y+2}">${esc(sec(S.s).toUpperCase())}${ui.mapSec?'  ✕':''}</text>`;
  });
  box.innerHTML = svg + '</svg>';
}

// ---------- Screener: filters + column views, sortable ----------
const CAPS = [['','Any Size'],['mega','Mega ($200B+)'],['large','Large ($10-200B)'],['mid','Mid ($2-10B)'],['small','Small (under $2B)']];
const CAP_T = {mega:o=>o.marketCapRaw>=2e11, large:o=>o.marketCapRaw>=1e10&&o.marketCapRaw<2e11, mid:o=>o.marketCapRaw>=2e9&&o.marketCapRaw<1e10, small:o=>o.marketCapRaw<2e9};
const FILTERS = {
  sig:  ['FinSTR Signal', [['','Any'],['strong','Strong (80+)'],['weak','Weak (under 20)']], {strong:o=>o.signal>=80, weak:o=>ok(o.signal)&&o.signal<20}],
  pe:   ['P/E', [['','Any'],['u15','Under 15'],['u25','Under 25'],['o50','Over 50'],['neg','Negative or none']], {u15:o=>o.pe>0&&o.pe<15, u25:o=>o.pe>0&&o.pe<25, o50:o=>o.pe>50, neg:o=>!(o.pe>0)}],
  div:  ['Dividend Yield', [['','Any'],['pays','Pays a dividend'],['o2','Over 2%'],['o4','Over 4%'],['none','None']], {pays:o=>o.divYield>0, o2:o=>o.divYield>2, o4:o=>o.divYield>4, none:o=>!(o.divYield>0)}],
  perf: ['Performance', [['','Any'],['wu','Week up'],['wd','Week down'],['yu','YTD over +10%'],['yd','YTD under -10%']], {wu:o=>o.perfW>0, wd:o=>o.perfW<0, yu:o=>o.perfYTD>10, yd:o=>o.perfYTD<-10}],
  rsi:  ['RSI (14)', [['','Any'],['os','Oversold (under 30)'],['ob','Overbought (over 70)']], {os:o=>ok(o.rsi)&&o.rsi<30, ob:o=>o.rsi>70}],
  high: ['52-Week High', [['','Any'],['near','Within 2% of high'],['far','20% or more below']], {near:o=>o.fromHigh52>=-2, far:o=>ok(o.fromHigh52)&&o.fromHigh52<=-20}],
  rvol: ['Relative Volume', [['','Any'],['o15','Over 1.5'],['o2','Over 2']], {o15:o=>o.relVol>1.5, o2:o=>o.relVol>2}],
  beta: ['Beta', [['','Any'],['lo','Under 1 (calmer)'],['hi','Over 1.5 (swingier)']], {lo:o=>ok(o.beta)&&o.beta<1, hi:o=>o.beta>1.5}],
};
const VIEWS = {
  overview: ['Overview',  [['price','Price',o=>money(o.price)], ['changePercent','Change',o=>pct(o.changePercent),1], ['marketCapRaw','Mkt Cap',o=>big(o.marketCapRaw)]]],
  valuation:['Valuation', [['pe','P/E',o=>o.pe>0?num(o.pe):'—'], ['fpe','Fwd P/E',o=>o.fpe>0?num(o.fpe):'—'], ['divYield','Div %',o=>o.divYield>0?num(o.divYield,2)+'%':'—']]],
  returns:  ['Returns',   [['perfW','Week',o=>pct(o.perfW,1),1], ['perfM','Month',o=>pct(o.perfM,1),1], ['perfYTD','YTD',o=>pct(o.perfYTD,1),1]]],
  technical:['Technical', [['rsi','RSI',o=>num(o.rsi)], ['relVol','Rel Vol',o=>ok(o.relVol)?num(o.relVol,2)+'×':'—'], ['fromHigh52','From High',o=>pct(o.fromHigh52,1),1]]],
};
function screened(f = ui.f){
  return QL.filter(o => (!f.sector || o.sector===f.sector) && (!f.cap || CAP_T[f.cap](o))
    && Object.entries(FILTERS).every(([k, d]) => !f[k] || (d[2][f[k]] ? d[2][f[k]](o) : true)));
}
const nFilters = () => Object.keys(FILTERS).filter(k=>ui.f[k]).length;
function viewScreener(){
  const secs = [...new Set(QL.map(o=>o.sector).filter(Boolean))].sort();
  const [ , cols] = VIEWS[ui.view] || VIEWS.overview, {k, d} = ui.sort;
  const rows = screened().sort((a,b)=>{ if(k==='ticker') return d*a.ticker.localeCompare(b.ticker);
    const x = a[k], y = b[k]; if(!ok(x) && !ok(y)) return 0; if(!ok(x)) return 1; if(!ok(y)) return -1; return d*(x-y); });
  const th = (key, label) => { const on = k===key; return `<button type="button" data-sort="${key}" aria-sort="${on?(d<0?'descending':'ascending'):'none'}">${label}${on?ic(d<0?'sort-down':'sort-up'):''}</button>`; };
  const nf = nFilters();
  return `
  <div class="grid3">
    <select class="sel" id="fSector" aria-label="Sector"><option value="">All Sectors</option>${secs.map(s=>`<option value="${esc(s)}" ${ui.f.sector===s?'selected':''}>${esc(sec(s))}</option>`).join('')}</select>
    <select class="sel" id="fCap" aria-label="Market cap">${CAPS.map(([v,l])=>`<option value="${v}" ${(ui.f.cap||'')===v?'selected':''}>${l}</option>`).join('')}</select>
    <button type="button" class="btn sm" data-filters="1" ${nf?'style="border-color:var(--accent);color:var(--accent)"':''}>Filters${nf?' · '+nf:''}</button>
  </div>
  <div class="pills" role="group" aria-label="Columns">${Object.entries(VIEWS).map(([key,v])=>`<button type="button" data-view="${key}" aria-pressed="${ui.view===key}">${v[0]}</button>`).join('')}</div>
  <div class="hd"><h2>${rows.length} Stock${rows.length===1?'':'s'}</h2><small>Tap a column to sort</small></div>
  ${rows.length ? `<div class="tbl" style="--cols:3;--cw:62px"><div class="tr th"><span>${th('ticker','Ticker')}</span>${cols.map(c=>`<span>${th(c[0], c[1])}</span>`).join('')}</div>
    ${rows.slice(0, ui.shown).map(o=>`<button type="button" class="tr" data-tk="${esc(o.ticker)}">${tkCell(o)}${cols.map(c=>cell(c[2](o), c[3]?cls(o[c[0]]):'')).join('')}</button>`).join('')}
    ${rows.length>ui.shown?`<button type="button" class="more" data-more="1">Show ${Math.min(50, rows.length-ui.shown)} more</button>`:''}</div>`
    : `<div class="tbl"><p class="empty">No stock passes every filter. Loosen one in Filters.</p></div>`}`;
}
function openFilters(){
  const draw = () => {
    const n = screened().length;
    $('#sheetBody').innerHTML = `<div class="sh"><h3 id="sheetTitle">Filters</h3><div class="sub" id="fcount">${n} of ${QL.length} stocks match</div></div>
      <div class="card" style="display:grid;gap:8px">${Object.entries(FILTERS).map(([k,[label,opts]])=>`<label style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.3fr);gap:8px;align-items:center;font-size:13px">${label}
        <select class="sel" data-filter="${k}" aria-label="${label}">${opts.map(([v,l])=>`<option value="${v}" ${(ui.f[k]||'')===v?'selected':''}>${l}</option>`).join('')}</select></label>`).join('')}</div>
      <div class="dock btns"><button type="button" class="btn" data-freset="1">Reset</button><button type="button" class="btn pri" id="fshow" data-fdone="1">Show ${n} Stock${n===1?'':'s'}</button></div>`;
  };
  openSheet('', 'Filters'); draw(); openFilters.draw = draw;
}
function filterCount(){      // update the counts without redrawing, so the select being changed keeps focus
  const n = screened().length;
  $('#fcount').textContent = `${n} of ${QL.length} stocks match`; $('#fshow').textContent = `Show ${n} Stock${n===1?'':'s'}`;
}

// ---------- Portfolio ----------
function viewPortfolio(){
  const v = Broker.value(acc, priceOf), tot = v.total - acc.startCash, day = dayPnL(), bp = Broker.buyingPower(acc, priceOf);
  const spy = spyNow(), spyRet = acc.spyStart && spy ? (spy/acc.spyStart - 1)*100 : null;
  const eq = acc.equity, tsec = (t)=>t>1e12?t:t*1000;
  const chart = eq.length >= 2 ? lineChart([
      {vals:eq.map(e=>e[1]), color:'var(--accent)', label:'Account'},
      {vals:eq.map(e=>e[2]&&acc.spyStart ? acc.startCash*e[2]/acc.spyStart : null), color:'var(--bench)', label:'S&P 500', dash:1}],
      {h:130, fmt:(x,axis)=>axis?'$'+(x/1000).toFixed(1)+'K':money(x), dates:eq.map(e=>etDay(tsec(e[0])) + ' ' + etTime(tsec(e[0])))}) : '';
  const pend = acc.orders.filter(o=>o.status==='pending').sort((a,b)=>b.t-a.t);
  const seg = ui.pseg;
  let body = '';
  if(seg==='orders'){
    body = pend.length ? `<div class="tbl">${pend.map(o=>`<div class="hrow"><div><b>${o.side==='buy'?'Buy':'Sell'} ${esc(o.tk)}</b><div class="w">${o.mode==='usd'?money(o.amt):shares(o.amt)+' shares'} · placed ${esc(etTime(o.t))}</div></div>
      <button type="button" class="btn sm" data-cancel="${esc(o.id)}">Cancel</button></div>`).join('')}</div><p class="note">Orders fill at the next price update, about ${esc(nextAt())}, at that update's price.</p>`
      : `<div class="tbl"><p class="empty">No pending orders.</p></div>`;
  } else if(seg==='history'){
    const hist = [...acc.orders.filter(o=>o.status!=='pending').map(o=>({t:o.fill?tsec(o.fill.t):(o.closedAt||o.t), o})), ...acc.divs.map(d=>({t:d.t, d})), ...(acc.splits||[]).map(x=>({t:x.t, sp:x}))].sort((a,b)=>b.t-a.t);
    body = hist.length ? `<div class="tbl">${hist.slice(0, ui.histN).map(h=>h.sp
        ? `<div class="hrow"><div><b>${esc(h.sp.tk)} ${esc(splitText(h.sp.ratio))}</b><div class="w">${esc(etDay(h.t))} · cost unchanged</div></div><b class="num">${shares(h.sp.sh)} sh</b></div>`
        : h.d
        ? `<div class="hrow"><div><b>Dividend ${esc(h.d.tk)}</b><div class="w">${shares(h.d.sh)} sh · ex-date ${esc(h.d.exd)} · estimated</div></div><b class="num pos">${smoney(h.d.amt)}</b></div>`
        : `<div class="hrow"><div><b>${h.o.side==='buy'?'Bought':'Sold'} ${esc(h.o.tk)}${h.o.status!=='filled'?` <span class="dim">· ${esc(h.o.status)}</span>`:''}</b>
            <div class="w">${h.o.fill?`${shares(h.o.fill.sh)} sh at ${money(h.o.fill.px)} · ${esc(etDay(h.t))}`:esc(h.o.note||'')}</div></div>
            <div style="text-align:right">${h.o.fill?`<b class="num">${money(h.o.fill.usd)}</b>${h.o.fill.pnl!=null?`<div class="w num ${cls(h.o.fill.pnl)}">${smoney(h.o.fill.pnl)}</div>`:''}`:''}</div></div>`).join('')}
        ${hist.length>ui.histN?`<button type="button" class="more" data-hmore="1">Show more</button>`:''}</div>
        <button type="button" class="btn sm wide" data-csv="1">Export History (CSV)</button>`
      : `<div class="tbl"><p class="empty">Trades and dividends appear here.</p></div>`;
  } else {
    const pos = Object.entries(acc.positions).map(([tk,p])=>{ const q = Q[tk]||{ticker:tk}, mv = p.sh*(q.price||p.cost/p.sh); return {tk, q, p, mv, pnl:mv-p.cost}; }).sort((a,b)=>b.mv-a.mv);
    if(!pos.length) body = `<div class="tbl"><p class="empty">No holdings yet. Find a stock in Home, Maps or Screener, then tap Buy.</p></div>`;
    else {
      const inv = v.invested || 1, secs = {}; pos.forEach(x=>{ const s = x.q.sector||'Other'; secs[s] = (secs[s]||0) + x.mv; });
      const sl = Object.entries(secs).sort((a,b)=>b[1]-a[1]), top = sl[0];
      const fac = {}; Object.keys(FACT).forEach(k=>{ let w=0,s=0; pos.forEach(x=>{ const f = x.q.factors&&x.q.factors[k]; if(ok(f)){ s+=f*x.mv; w+=x.mv; } }); fac[k] = w? s/w : null; });
      const dy = pos.reduce((a,x)=>a + x.mv*((x.q.divYield||0)/100), 0) / inv * 100;
      body = table(['Ticker','Price','Value','Gain'], pos.map(x=>`<button type="button" class="tr" data-tk="${esc(x.tk)}">${tkCell(x.q, shares(x.p.sh)+' sh · avg '+money(x.p.cost/x.p.sh))}
          ${cell(money(x.q.price))}${cell(money(x.mv,0))}<span class="num ${cls(x.pnl)}">${pct(x.p.cost?x.pnl/x.p.cost*100:0,1)}</span></button>`), {cw:62})
        + `<div class="hd"><h2>Allocation</h2><small>by sector</small></div><div class="card">
          <div class="alloc">${sl.map(([s,m],i)=>`<span style="width:${(m/inv*100).toFixed(2)}%;background:${SEC_COL[i%SEC_COL.length]}"></span>`).join('')}</div>
          ${sl.map(([s,m],i)=>`<div class="arow"><span><i style="background:${SEC_COL[i%SEC_COL.length]}"></i>${esc(sec(s))}</span><b class="num">${(m/inv*100).toFixed(1)}%</b></div>`).join('')}
          ${top && top[1]/inv > 0.4 && pos.length>1 ? `<div class="warn">${(top[1]/inv*100).toFixed(0)}% of your stocks are in ${esc(sec(top[0]))}: one sector moves most of the account.</div>` : ''}</div>
        <div class="hd"><h2>Portfolio Profile</h2><small>weighted by value</small></div><div class="card">
          ${Object.entries(FACT).map(([k,l])=>fac[k]==null?'':`<div class="bar"><span>${l}</span><div class="t"><span style="width:${Math.round(fac[k])}%"></span></div><b class="num">${Math.round(fac[k])}</b></div>`).join('')}
          <div class="arow"><span>Estimated Dividend Yield</span><b class="num">${dy.toFixed(2)}%</b></div></div>
        <p class="note">Percentile scores against the S&amp;P 500 (100 = best). A description of what you hold, not a recommendation.</p>`;
    }
  }
  return `
  <div class="card">
    <div class="dim" style="font-size:12px">Practice Account</div><div class="kpi num">${money(v.total)}</div>
    <div class="num" style="font-size:13px;font-weight:600"><span class="${cls(day)}">${smoney(day)} today</span> · <span class="${cls(tot)}">${smoney(tot)} (${pct(tot/acc.startCash*100)})</span></div>
    <div class="tiles t3" style="margin-top:8px">${[['Buying Power', money(bp,0), ''], ['Invested', money(v.invested,0), ''], ['S&P Since Start', pct(spyRet), cls(spyRet)]]
      .map(([l,x,c])=>`<div class="tile" style="background:var(--panel2)"><div class="l">${esc(l)}</div><div class="v num ${c}">${x}</div></div>`).join('')}</div>
    <div style="margin-top:8px">${chart ? chart + `<div class="legend"><span><i style="background:var(--accent)"></i>Your account</span><span><i style="background:var(--bench)"></i>Same $100,000 in the S&amp;P 500</span></div>`
      : `<p class="note">Your chart starts after the next price update, about ${esc(nextAt())}.</p>`}</div>
  </div>
  <div class="pills" role="group" aria-label="Portfolio view">${[['holdings','Holdings'],['orders',`Orders${pend.length?' ('+pend.length+')':''}`],['history','History']].map(([k,l])=>`<button type="button" data-pseg="${k}" aria-pressed="${seg===k}">${l}</button>`).join('')}</div>
  ${body}
  <div class="hd"><h2>Account</h2><small>started ${esc(etDay(acc.created))}</small></div>
  <div class="card"><button type="button" class="btn sm wide" id="resetBtn">Reset to $100,000</button></div>
  <p class="note">A simulation with paper money, not investment advice. Prices come from Yahoo Finance via FinSTR's scheduled updates and can be hours old; orders fill at the first update after you place them. Dividends are estimated and stock splits are applied automatically; fees and taxes are not modelled. Your account lives on this device only.</p>`;
}
// Install: Android Chrome offers a real prompt (beforeinstallprompt); iPhone browsers need Share > Add to Home Screen.
const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform==='MacIntel' && navigator.maxTouchPoints>1);
function installUI(){ const b = $('#installBtn'); if(b) b.hidden = installed(); }
async function install(){
  if(installEvt){ const e = installEvt; installEvt = null; e.prompt(); try{ const c = await e.userChoice; if(c.outcome==='accepted') toast('Installing FinSTR Paper…'); }catch(err){} return; }
  const ios = isIOS();
  openSheet(`<div class="sh"><h3 id="sheetTitle">Install FinSTR Paper</h3><div class="sub">Opens full screen from your home screen, like an app</div></div>
    <div class="card"><ol class="steps">${ios
      ? `<li>Tap the <b>Share</b> button (the square with an arrow, at the bottom in Safari or the top right in Chrome).</li><li>Scroll and tap <b>Add to Home Screen</b>, then <b>Add</b>.</li>`
      : `<li>Tap the Chrome menu <b>⋮</b> at the top right.</li><li>Tap <b>Install app</b>. If you only see <b>Add to Home screen</b>, tap it and pick <b>Install</b>, not Create shortcut (a shortcut shows a small Chrome badge).</li>`}</ol></div>
    <div class="dock"><button type="button" class="btn pri wide" id="startBtn">Done</button></div>`, 'Install');
}

// ---------- Watchlist ----------
function viewWatch(){
  const rows = [...watch].map(t=>Q[t]).filter(Boolean);
  return `<div class="hd"><h2>Watchlist</h2><small>${rows.length} stock${rows.length===1?'':'s'}</small></div>
  ${rows.length ? table(['Ticker','Last','Change','Week'], rows.map(o=>`<button type="button" class="tr" data-tk="${esc(o.ticker)}">${tkCell(o)}${cell(money(o.price))}${cell(pct(o.changePercent), cls(o.changePercent))}${cell(pct(o.perfW,1), cls(o.perfW))}</button>`))
    : `<div class="tbl"><p class="empty">Tap the star on any stock to follow it here.</p></div>`}`;
}

// ---------- sheets ----------
let lastFocus = null;
function openSheet(html, label){
  lastFocus = document.activeElement;
  $('#sheetBody').innerHTML = html; $('#sheet').hidden = false; $('#sheetBg').hidden = false; $('#sheet').scrollTop = 0;
  $('#sheet').setAttribute('aria-label', label||'Details'); document.body.style.overflow = 'hidden';
  setTimeout(()=>{ const x = $('#sheetX'); if(x && !$('#sheet').contains(document.activeElement)) x.focus({preventScroll:true}); }, 30);
}
function closeSheet(){
  $('#sheet').hidden = true; $('#sheetBg').hidden = true; document.body.style.overflow = ''; ui.stock = null; ui.trade = null; openFilters.draw = null;
  render(); if(lastFocus && lastFocus.isConnected && lastFocus.focus) try{ lastFocus.focus({preventScroll:true}); }catch(e){}
}

function openStock(tk){
  const o = Q[tk]; if(!o) return;
  ui.stock = tk; hideSugg();
  const p = acc.positions[tk], fr = Broker.freeShares(acc, tk, priceOf);
  const ed = (s) => s ? new Date(s+'T12:00').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}) : '—';
  const snap = [
    ['Market Cap', big(o.marketCapRaw)], ['P/E', o.pe>0?num(o.pe,2):'—'], ['Forward P/E', o.fpe>0?num(o.fpe,2):'—'], ['PEG', num(o.peg,2)],
    ['P/S', num(o.ps,2)], ['P/B', num(o.pb,2)], ['EPS (TTM)', ok(o.eps)?money(o.eps):'—'], ['Dividend', o.divYield>0?num(o.divYield,2)+'%':'—'],
    ['ROE', ok(o.roe)?num(o.roe)+'%':'—'], ['Profit Margin', ok(o.profitMargin)?num(o.profitMargin)+'%':'—'], ['Beta', num(o.beta,2)], ['RSI (14)', num(o.rsi)],
    ['Volume', vol(o.volume)], ['Avg Volume', vol(o.avgVolume)], ['Rel Volume', ok(o.relVol)?num(o.relVol,2)+'×':'—'], ['Short Float', ok(o.shortFloat)?num(o.shortFloat)+'%':'—'],
    ['52W High', money(o.high52)], ['52W Low', money(o.low52)], ['From 52W High', pct(o.fromHigh52)], ['Target Price', money(o.target)],
    ['Perf Week', pct(o.perfW)], ['Perf Month', pct(o.perfM)], ['Perf Quarter', pct(o.perfQ)], ['Perf YTD', pct(o.perfYTD)],
    ['Perf Year', pct(o.perfY)], ['Analyst Mean (1-5)', num(o.recMean,2)], ['Earnings', ed(o.earningsDate)], ['Ex-Dividend', ed(o.exDividendDate)]];
  const colored = new Set(['From 52W High','Perf Week','Perf Month','Perf Quarter','Perf YTD','Perf Year']);
  openSheet(`
    <button type="button" class="star" data-star="${esc(tk)}" aria-pressed="${watch.has(tk)}" aria-label="Watchlist">${ic('star')}</button>
    <div class="sh"><h3 id="sheetTitle">${esc(tk)} ${sigB(o.signal)}</h3><div class="sub">${esc(o.name)} · ${esc(sec(o.sector))}${o.industry?' · '+esc(o.industry):''}</div></div>
    <div class="qp"><span class="kpi num">${money(o.price)}</span><b class="num ${cls(o.changePercent)}">${pct(o.changePercent)}</b><span class="dim" style="font-size:12px">${esc(pricesAt())}</span></div>
    <div class="pills" role="group" aria-label="Chart range">${['1M','3M','6M','1Y','2Y'].map(r=>`<button type="button" data-range="${r}" aria-pressed="${ui.range===r}">${r}</button>`).join('')}</div>
    <div id="schart" style="min-height:150px"><p class="note">Loading chart…</p></div>
    ${p?`<div class="card"><div class="arow"><span class="dim">You Hold</span><b class="num">${shares(p.sh)} sh · ${money(p.sh*o.price)}</b></div>
      <div class="arow"><span class="dim">Average Cost</span><b class="num">${money(p.cost/p.sh)}</b></div><div class="arow"><span class="dim">Gain / Loss</span><b class="num ${cls(p.sh*o.price-p.cost)}">${smoney(p.sh*o.price-p.cost)}</b></div></div>`:''}
    <div class="snap">${snap.map(([k,x])=>`<div><span>${esc(k)}</span><b class="num ${colored.has(k)?cls(parseFloat(x)):''}">${esc(x)}</b></div>`).join('')}</div>
    <div class="hd"><h2>FinSTR Factors</h2><small>percentile vs the S&amp;P 500</small></div>
    <div class="card">${Object.entries(FACT).map(([k,l])=>!ok(o.factors[k])?'':`<div class="bar"><span>${l}</span><div class="t"><span style="width:${Math.round(o.factors[k])}%"></span></div><b class="num">${Math.round(o.factors[k])}</b></div>`).join('')}</div>
    <p class="note"><a href="../stock/${encodeURIComponent(tk)}/">Full research on FinSTR</a></p>
    <div class="dock btns"><button type="button" class="btn buy" data-trade="buy">Buy</button><button type="button" class="btn" data-trade="sell" ${fr>0?'':'disabled'}>Sell</button></div>`, tk);
  drawStockChart(tk);
}
async function drawStockChart(tk){
  try{
    const h = HIST[tk] || (HIST[tk] = (await getJSON('quote/' + encodeURIComponent(tk) + '.json')).history);
    if(ui.stock!==tk || !$('#schart')) return;
    const n = {'1M':22,'3M':64,'6M':128,'1Y':252,'2Y':504}[ui.range], c = h.c.slice(-n), d = h.d.slice(-n), ch = (c[c.length-1]/c[0]-1)*100;
    $('#schart').innerHTML = lineChart([{vals:c, color:`var(--${ch>=0?'pos':'neg'})`, label:tk}], {h:150, fmt:(v,axis)=>axis?money(v,v>=100?0:2):money(v),
        dates:d.map(s=>new Date(s+'T12:00').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}))})
      + `<div class="legend"><span>Daily closes, ${esc(d[0])} to ${esc(d[d.length-1])}</span><span class="num ${cls(ch)}" style="font-weight:600">${pct(ch)} over ${ui.range}</span></div>`;
  }catch(e){ const b = $('#schart'); if(b) b.innerHTML = '<p class="note">The chart could not be loaded.</p>'; }
}

function openTrade(tk, side){
  const o = Q[tk]; ui.trade = {tk, side, mode:'usd'};
  openSheet(`<div class="sh"><h3 id="sheetTitle"></h3><div class="sub">${esc(o.name)} · last ${money(o.price)} at ${esc(lastAt())}</div></div>
    <div class="btns">
      <div class="pills" role="group" aria-label="Side"><button type="button" data-side="buy">Buy</button><button type="button" data-side="sell">Sell</button></div>
      <div class="pills" role="group" aria-label="Order in"><button type="button" data-mode="usd" aria-pressed="true">Dollars</button><button type="button" data-mode="sh" aria-pressed="false">Shares</button></div>
    </div>
    <label class="field"><span id="unitPre">$</span><input id="amt" inputmode="decimal" autocomplete="off" placeholder="0" aria-label="Amount"><span id="unitPost"></span></label>
    <div class="chips" id="quick"></div>
    <div class="card est" id="est"></div><div class="err" id="terr"></div>
    <p class="legal">Fills at the next price update, about ${esc(nextAt())}, at that update's price, not the price above, even if the app is closed by then. If the price rises and your cash runs short, a share order fills as many shares as the cash covers. A simulation, not investment advice.</p>
    <div class="dock"><button type="button" class="btn wide" id="place"></button></div>`, 'Trade ' + tk);
  tradeRefresh(true);
}
function tradeRefresh(full){
  const t = ui.trade, o = Q[t.tk], px = o.price, bp = Broker.buyingPower(acc, priceOf), fr = Broker.freeShares(acc, t.tk, priceOf);
  if(full){
    $('#sheetTitle').textContent = (t.side==='buy'?'Buy ':'Sell ') + t.tk;
    document.querySelectorAll('[data-side]').forEach(b=>b.setAttribute('aria-pressed', b.dataset.side===t.side));
    document.querySelectorAll('[data-mode]').forEach(b=>b.setAttribute('aria-pressed', b.dataset.mode===t.mode));
    const pl = $('#place'); pl.className = 'btn wide ' + (t.side==='buy'?'buy':'sell'); pl.textContent = t.side==='buy' ? 'Place Buy Order' : 'Place Sell Order';
    $('#unitPre').textContent = t.mode==='usd' ? '$' : ''; $('#unitPost').textContent = t.mode==='sh' ? 'shares' : '';
    const quick = t.side==='buy'
      ? (t.mode==='usd' ? [[1000,'$1,000'],[5000,'$5,000'],[bp*0.1,'10%'],[bp*0.25,'25%'],[bp,'Max']] : [[1,'1'],[5,'5'],[10,'10'],[Math.floor(bp/px*1e4)/1e4,'Max']])
      : (t.mode==='usd' ? [[fr*px*0.25,'25%'],[fr*px*0.5,'50%'],[fr*px,'All']] : [[fr*0.25,'25%'],[fr*0.5,'50%'],[fr,'All']]);
    $('#quick').innerHTML = quick.filter(q=>q[0]>0).map(([v,l])=>`<button type="button" class="chip" data-q="${t.mode==='usd'?Math.floor(v*100)/100:Math.floor(v*1e6)/1e6}">${l}</button>`).join('');
  }
  const a = parseFloat(String($('#amt').value).replace(/[,$]/g,'')) || 0, sh = t.mode==='usd' ? a/px : a, usd = t.mode==='usd' ? a : a*px;
  $('#est').innerHTML = `<div class="arow"><span class="dim">Estimated Shares</span><b class="num">${a>0?shares(sh):'—'}</b></div>
    <div class="arow"><span class="dim">Estimated ${t.side==='buy'?'Cost':'Proceeds'}</span><b class="num">${a>0?money(usd):'—'}</b></div>
    ${t.side==='buy' ? `<div class="arow"><span class="dim">Buying Power</span><b class="num">${money(bp)}</b></div>` : `<div class="arow"><span class="dim">Shares You Can Sell</span><b class="num">${shares(fr)}</b></div>`}`;
}
async function placeTrade(){
  const t = ui.trade, a = parseFloat(String($('#amt').value).replace(/[,$]/g,'')), btn = $('#place');
  if(!(a > 0)){ $('#terr').textContent = 'Enter an amount above zero.'; return; }
  btn.disabled = true;
  try{ await loadData(); await settle(); }      // newest update first, so a phone clock set back cannot reach an older price
  catch(e){ btn.disabled = false; $('#terr').textContent = 'You are offline. Connect to place an order.'; return; }
  btn.disabled = false;
  if(ui.trade !== t) return;                     // the sheet was closed while prices loaded: place nothing
  const r = Broker.placeOrder(acc, {tk:t.tk, side:t.side, mode:t.mode, amt:a}, priceOf, Date.now());
  if(!r.ok){ $('#terr').textContent = r.error; return; }
  saveAcc(); closeSheet();
  toast(`Order placed: ${t.side} ${t.mode==='usd'?money(r.order.amt):shares(r.order.amt)+' shares'} ${t.tk}. Fills about ${nextAt()}.`);
}

function welcome(){
  openSheet(`<div class="sh"><h3 id="sheetTitle">$100,000 Practice Account</h3><div class="sub">Paper money on real S&amp;P 500 prices</div></div>
    <div class="card"><ol class="steps">
      <li>Find a stock in <b>Home</b>, <b>Maps</b> or <b>Screener</b>, then tap <b>Buy</b>.</li>
      <li>Orders fill at <b>the next price update</b> (about hourly on trading days, 10:30 AM to 4:20 PM ET), not the price on screen, even if you close the app.</li>
      <li>Track your account against the same $100,000 in the S&amp;P 500 in <b>Portfolio</b>.</li></ol></div>
    ${installed() ? '' : '<button type="button" class="btn wide" data-install="1">Install the App</button>'}
    <p class="legal">A simulation, not investment advice. Nothing is real and nothing can be lost. Your account stays on this device.</p>
    <div class="dock"><button type="button" class="btn pri wide" id="startBtn">Start</button></div>`, 'Welcome');
}

// ---------- search ----------
function hideSugg(){ const s = $('#sugg'); s.hidden = true; s.innerHTML = ''; $('#q').setAttribute('aria-expanded','false'); }
function showSugg(){
  const q = $('#q').value.trim().toLowerCase(), s = $('#sugg');
  if(!q){ hideSugg(); return; }
  const hits = [...QL.filter(o=>o.ticker.toLowerCase().startsWith(q)).sort((a,b)=>a.ticker.length-b.ticker.length||(b.marketCapRaw||0)-(a.marketCapRaw||0)),
                ...QL.filter(o=>!o.ticker.toLowerCase().startsWith(q) && (o.name||'').toLowerCase().includes(q)).sort((a,b)=>(b.marketCapRaw||0)-(a.marketCapRaw||0))].slice(0, 8);
  s.innerHTML = hits.length ? `<div style="--cols:2;--cw:64px">${hits.map(o=>`<button type="button" class="tr" role="option" data-tk="${esc(o.ticker)}">${tkCell(o)}${cell(money(o.price))}${cell(pct(o.changePercent), cls(o.changePercent))}</button>`).join('')}</div>`
    : `<p class="empty">No S&amp;P 500 stock matches "${esc(q)}".</p>`;
  s.hidden = false; $('#q').setAttribute('aria-expanded','true');
}

// ---------- events ----------
document.addEventListener('click', (e)=>{
  if(!e.target.closest('#sugg, .search')) hideSugg();
  const zoom = e.target.closest('[data-zoom]');
  if(zoom){ ui.mapSec = ui.mapSec ? '' : zoom.dataset.zoom; saveUI(); render(); return; }
  const b = e.target.closest('button, a, rect[data-tk]'); if(!b) return;
  const d = b.dataset;
  if(b.closest('.tabs') && d.tab){ setTab(d.tab); return; }
  if(d.go){ e.preventDefault(); setTab(d.go); return; }
  if(d.tk){ $('#q').value = ''; openStock(d.tk); return; }
  if(d.sigmore){ ui.sigN += 20; render(); return; }
  if(d.mapp){ ui.mapP = d.mapp; saveUI(); render(); return; }
  if(d.view){ ui.view = d.view; ui.shown = 50; saveUI(); render(); return; }
  if(d.sort){ ui.sort = ui.sort.k===d.sort ? {k:d.sort, d:-ui.sort.d} : {k:d.sort, d:d.sort==='ticker'?1:-1}; saveUI(); render(); return; }
  if(d.more){ ui.shown += 50; render(); return; }
  if(d.filters){ openFilters(); return; }
  if(d.freset){ Object.keys(FILTERS).forEach(k=>delete ui.f[k]); saveUI(); openFilters.draw && openFilters.draw(); return; }
  if(d.fdone){ ui.shown = 50; closeSheet(); return; }
  if(d.pseg){ ui.pseg = d.pseg; saveUI(); render(); return; }
  if(d.hmore){ ui.histN += 30; render(); return; }
  if(d.range){ ui.range = d.range; saveUI(); b.parentNode.querySelectorAll('button').forEach(x=>x.setAttribute('aria-pressed', x===b)); drawStockChart(ui.stock); return; }
  if(d.star){ const t = d.star; watch.has(t) ? watch.delete(t) : watch.add(t); saveWatch(); b.setAttribute('aria-pressed', watch.has(t)); toast(watch.has(t)?`${t} added to your watchlist`:`${t} removed from your watchlist`); return; }
  if(d.trade){ openTrade(ui.stock, d.trade); return; }
  if(d.side && ui.trade){ ui.trade.side = d.side; $('#amt').value = ''; $('#terr').textContent = ''; tradeRefresh(true); return; }
  if(d.mode && ui.trade){ ui.trade.mode = d.mode; $('#amt').value = ''; $('#terr').textContent = ''; tradeRefresh(true); return; }
  if(d.q!=null && ui.trade){ $('#amt').value = d.q; $('#terr').textContent = ''; tradeRefresh(); return; }
  if(b.id==='place'){ placeTrade(); return; }
  if(d.cancel){ if(Broker.cancelOrder(acc, d.cancel, Date.now())){ saveAcc(); toast('Order cancelled.'); render(); } return; }
  if(d.csv){ exportCSV(); return; }
  if(d.install || b.id==='installBtn'){ install(); return; }
  if(b.id==='resetBtn'){
    if(b.dataset.armed!=='1'){ b.dataset.armed='1'; b.textContent='Tap again to reset'; setTimeout(()=>{ if(b.isConnected){ b.dataset.armed=''; b.textContent='Reset to $100,000'; } }, 4000); return; }
    acc = Broker.newAccount(Date.now(), spyNow()); Broker.recordEquity(acc, asOf, acc.startCash, spyNow()); saveAcc(); toast('New account: $100,000 cash.'); render(); return; }
  if(b.id==='startBtn' || b.id==='sheetX'){ closeSheet(); return; }
});
document.addEventListener('input', (e)=>{
  if(e.target.id==='q') showSugg();
  else if(e.target.id==='amt'){ $('#terr').textContent = ''; tradeRefresh(); }
});
document.addEventListener('change', (e)=>{
  const t = e.target;
  if(t.id==='sigSel'){ ui.sig = t.value; ui.sigN = 10; saveUI(); render(); }
  else if(t.id==='mapSec'){ ui.mapSec = t.value; saveUI(); render(); }
  else if(t.id==='fSector'){ ui.f.sector = t.value; ui.shown = 50; saveUI(); render(); }
  else if(t.id==='fCap'){ ui.f.cap = t.value; ui.shown = 50; saveUI(); render(); }
  else if(t.dataset.filter){ ui.f[t.dataset.filter] = t.value; saveUI(); filterCount(); }
});
document.addEventListener('keydown', (e)=>{
  if(e.key==='Escape'){ if(!$('#sheet').hidden) closeSheet(); else hideSugg(); }
  if(e.key==='Enter' && e.target.id==='amt') placeTrade();
  if(e.key==='Enter' && e.target.id==='q'){ const f = $('#sugg [data-tk]'); if(f){ $('#q').value = ''; $('#q').blur(); openStock(f.dataset.tk); } }
});
$('#sheetBg').addEventListener('click', closeSheet);
window.addEventListener('beforeinstallprompt', (e)=>{ e.preventDefault(); installEvt = e; installUI(); });
window.addEventListener('appinstalled', ()=>{ installEvt = null; installUI(); toast('FinSTR Paper is on your home screen.'); });
window.addEventListener('resize', ()=>{ clearTimeout(drawMap._t); drawMap._t = setTimeout(()=>{ if(ui.tab==='maps') drawMap(); }, 150); });
document.addEventListener('visibilitychange', ()=>{ if(document.visibilityState==='visible' && Date.now() - (refresh._at||0) > 5*60000) refresh(); });

function exportCSV(){
  const tsec = (t)=>t>1e12?t:t*1000;
  const lines = [['date','type','ticker','shares','price','amount','realized_pnl','status'].join(',')];
  acc.orders.forEach(o=>lines.push([new Date(o.fill?tsec(o.fill.t):o.t).toISOString(), o.side, o.tk, o.fill?o.fill.sh:'', o.fill?o.fill.px:'', o.fill?o.fill.usd:o.amt, o.fill&&o.fill.pnl!=null?o.fill.pnl:'', o.status].join(',')));
  acc.divs.forEach(d=>lines.push([new Date(d.t).toISOString(),'dividend',d.tk,d.sh,'',d.amt,'','estimated'].join(',')));
  const u = URL.createObjectURL(new Blob([lines.join('\n')], {type:'text/csv'})), a = document.createElement('a');
  a.href = u; a.download = 'finstr-paper-history.csv'; a.click(); setTimeout(()=>URL.revokeObjectURL(u), 1000);
}

async function refresh(){
  refresh._at = Date.now();
  try{ await loadData(); }catch(e){ console.warn(e); }
  if(QL.length && acc) await settle();
  if($('#sheet').hidden) render();
}

// ---------- start ----------
if('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(()=>{});
(async function start(){
  document.querySelectorAll('[data-icon]').forEach(el=>el.innerHTML = icon(el.dataset.icon));
  installUI();
  watch = new Set(load(WL_KEY, []));
  acc = load(ACC_KEY, null);
  try{ await loadData(); }catch(e){ console.warn(e); }
  const first = !acc && QL.length;
  if(first){ acc = Broker.newAccount(Date.now(), spyNow()); Broker.recordEquity(acc, asOf, acc.startCash, spyNow()); saveAcc(); }
  refresh._at = Date.now();
  if(QL.length && !first) await settle();
  setTab(ui.tab);
  if(first) welcome();
})();
})();
