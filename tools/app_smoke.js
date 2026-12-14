// FinSTR Paper smoke test: runs app/app.js against a minimal fake page in Node (no browser needed).
// Renders every tab, all signal lists, map periods, screener views, filters, stock and trade sheets, then a full
// buy -> fill -> sell cycle, and checks the desktop site's localStorage is byte-identical afterwards.
// Needs a local data/ folder (python pipeline/fetch.py, or python pipeline/ticks.py on an existing screener.json).
// Run: node tools/app_smoke.js
const fs = require('fs'), path = require('path');
const APP = process.argv[2] || path.join(__dirname, '..', 'app'), DATA = path.join(APP, '..', 'data');
const store = new Map(Object.entries({finstr_watchlist:'["AAPL"]', finstr_portfolio_v1:'{"version":1,"holdings":[{"id":"x","ticker":"MSFT"}]}', finstr_theme:'light', 'sb-qfepedbeyeefhmxqfpis-auth-token':'{"t":1}'}));
const desktopBefore = JSON.stringify([...store].filter(([k])=>!k.startsWith('fsp_')).sort());
const reg = {};
class El { constructor(id){ this.id=id; this.innerHTML=''; this.textContent=''; this.hidden=false; this.dataset={}; this.style={}; this.value=''; this.attrs={}; this.clientWidth=304; this.offsetWidth=120; this.isConnected=true; }
  setAttribute(k,v){ this.attrs[k]=String(v); } removeAttribute(k){ delete this.attrs[k]; } getAttribute(k){ return this.attrs[k]; }
  addEventListener(){} focus(){} blur(){} contains(){ return false; } closest(){ return null; } querySelector(){ return null; } querySelectorAll(){ return []; }
  getBoundingClientRect(){ return {left:0,top:0,width:304,height:150,right:304}; } }
const get = (id) => reg[id] || (reg[id] = new El(id));
const handlers = {};
global.window = global;
global.document = { querySelector:(s)=> s.startsWith('#') && !s.includes(' ') ? get(s.slice(1)) : null, querySelectorAll:()=>[], addEventListener:(t,f)=>(handlers[t]=handlers[t]||[]).push(f),
  createElement:()=>new El('x'), body:{style:{}}, activeElement:null, visibilityState:'visible', head:{appendChild(){}} };
global.localStorage = { getItem:k=>store.has(k)?store.get(k):null, setItem:(k,v)=>store.set(k,String(v)), removeItem:k=>store.delete(k) };
Object.defineProperty(global, 'navigator', {value:{userAgent:'iPhone', standalone:false}, configurable:true});
global.matchMedia = ()=>({matches:false}); global.innerWidth=390; global.innerHeight=800; global.scrollTo=()=>{}; global.addEventListener=()=>{};
let extraSnap = false;
global.fetch = async (u) => { const f = path.join(DATA, decodeURIComponent(u.replace('../data/',''))); if(!fs.existsSync(f)) return {ok:false,status:404};
  let j = JSON.parse(fs.readFileSync(f,'utf8'));
  if(extraSnap && u.endsWith('ticks.json')){ const l = j.snaps[j.snaps.length-1]; j.snaps.push({t:Math.floor(Date.now()/1000)+5, s:1, p:l.p.map(x=>x==null?null:Math.round(x*101)/100)}); }
  return {ok:true, json:async()=>j}; };
eval(fs.readFileSync(path.join(APP,'icons.js'),'utf8'));
global.Broker = require(path.join(APP,'broker.js'));
let src = fs.readFileSync(path.join(APP,'app.js'),'utf8');
src = src.replace(/\}\)\(\);\s*$/, `window.__t={viewHome,viewMaps,viewScreener,viewPortfolio,viewWatch,setTab,openStock,openTrade,placeTrade,openFilters,screened,drawMap,refresh,ui,closeSheet,get acc(){return acc}};})();`);
eval(src);
const problems = [];
function check(name, html){
  if(/undefined|NaN|\[object/.test(html)) problems.push(name + ': ' + html.match(/.{0,50}(undefined|NaN|\[object).{0,30}/)[0]);
  const st = []; const re = /<\/?([a-zA-Z][\w-]*)[^>]*?(\/?)>/g; let m; const voids = new Set(['br','img','input','line','circle','polyline','rect','path','option','meta','link']);
  while((m = re.exec(html))){ const t = m[1].toLowerCase(); if(voids.has(t) || m[2]==='/') continue; if(m[0][1]==='/'){ if(st.pop()!==t){ problems.push(name+': unbalanced </'+t+'>'); return; } } else st.push(t); }
  if(st.length) problems.push(name + ': unclosed ' + st.slice(-3).join(','));
}
(async()=>{
  await new Promise(r=>setTimeout(r,300));
  const T = window.__t;
  check('welcome', get('sheetBody').innerHTML); T.closeSheet();
  for(const tab of ['home','maps','screener','portfolio','watchlist']){ T.setTab(tab); check(tab, get('main').innerHTML); }
  T.setTab('maps'); const tiles = (get('map').innerHTML.match(/data-tk=/g)||[]).length; check('map svg', get('map').innerHTML);
  for(const p of ['w','m','ytd']){ T.ui.mapP = p; T.setTab('maps'); check('map '+p, get('map').innerHTML); }
  T.ui.mapSec = 'Information Technology'; T.setTab('maps'); const techTiles = (get('map').innerHTML.match(/data-tk=/g)||[]).length; T.ui.mapSec = ''; T.ui.mapP='d';
  for(const sig of ['gainers','losers','newhigh','newlow','overbought','oversold','unusual','active','earnings','signal']){ T.ui.sig = sig; T.setTab('home'); check('signal '+sig, get('main').innerHTML); }
  const sigCounts = {}; for(const v of ['overview','valuation','returns','technical']){ T.ui.view = v; T.setTab('screener'); check('view '+v, get('main').innerHTML); }
  T.ui.f = {div:'o2', sector:'Utilities'}; const nf = T.screened().length; T.openFilters(); check('filters', get('sheetBody').innerHTML); T.closeSheet(); T.ui.f = {};
  T.ui.sort = {k:'rsi', d:1}; T.setTab('screener'); check('sorted', get('main').innerHTML);
  T.openStock('AAPL'); check('stock', get('sheetBody').innerHTML); await new Promise(r=>setTimeout(r,200)); check('stock chart', get('schart').innerHTML);
  const chartOK = get('schart').innerHTML.includes('polyline');
  T.openTrade('AAPL','buy'); get('amt').value = '5000'; check('trade', get('sheetBody').innerHTML); await T.placeTrade();
  const pending = T.acc.orders.map(o=>o.status).join();
  extraSnap = true; await T.refresh(); const filled = T.acc.orders.map(o=>o.status + (o.fill?'@'+o.fill.px:'')).join();
  for(const s of ['holdings','orders','history']){ T.ui.pseg = s; T.setTab('portfolio'); check('portfolio '+s, get('main').innerHTML); }
  T.openStock('AAPL'); T.openTrade('AAPL','sell'); get('amt').value = '1000'; await T.placeTrade(); await T.refresh();
  const after = JSON.stringify([...store].filter(([k])=>!k.startsWith('fsp_')).sort());
  console.log('map tiles all/tech:', tiles, techTiles, '| div>2% utilities:', nf, '| stock chart:', chartOK);
  console.log('order: pending ->', pending, '| after next update ->', filled, '| then sell ->', T.acc.orders.map(o=>o.side+':'+o.status).join(' '));
  console.log('cash', T.acc.cash.toFixed(2), 'positions', JSON.stringify(Object.fromEntries(Object.entries(T.acc.positions).map(([k,v])=>[k,+v.sh.toFixed(4)]))));
  console.log('keys written by app:', [...store.keys()].filter(k=>!['finstr_watchlist','finstr_portfolio_v1','finstr_theme','sb-qfepedbeyeefhmxqfpis-auth-token'].includes(k)).join(', '));
  console.log('desktop storage byte-identical:', after === desktopBefore);
  console.log(problems.length ? 'PROBLEMS:\n' + problems.join('\n') : 'all views rendered: no undefined/NaN, tags balanced');
})().catch(e=>{ console.log('CRASH', e.stack); process.exit(1); });
