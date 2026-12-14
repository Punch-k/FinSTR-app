"""FinSTR Paper screenshots at 320/360/390/430 px (Playwright, Edge or Chrome), with an overflow check per view, a
buy -> fill cycle, and a check that the desktop site's localStorage is unchanged by the app.
Serve the repo first:  python -m http.server 8765 --bind 127.0.0.1   then:  python tools/app_shots.py OUTDIR"""
import sys,json,time,os
from playwright.sync_api import sync_playwright
OUT=sys.argv[1];U="http://127.0.0.1:8765/app/";os.makedirs(OUT,exist_ok=True)
TICKS=json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)),"..","data","ticks.json"),encoding="utf-8"))
st={"fill":False}
def tr(route):
    d=json.loads(json.dumps(TICKS))
    if st["fill"]:
        last=d["snaps"][-1];d["snaps"].append({"t":int(time.time())+5,"s":1,"p":[None if p is None else round(p*1.01,2) for p in last["p"]]})
    route.fulfill(status=200,content_type="application/json",body=json.dumps(d))
OVF="()=>{const W=innerWidth,bad=[];document.querySelectorAll('main *, .sheet *').forEach(e=>{const r=e.getBoundingClientRect();if(r.width&&r.right>W+0.5&&!e.closest('svg'))bad.push((e.className||e.tagName)+':'+Math.round(r.right))});return [document.documentElement.scrollWidth,W,bad.slice(0,4)]}"
with sync_playwright() as pw:
    b=None
    for i in range(6):
        for ch in ("msedge","chrome"):
            try: b=pw.chromium.launch(channel=ch,headless=True,args=["--disable-gpu","--renderer-process-limit=1"]); print("launched",ch,"try",i); break
            except Exception as e: time.sleep(4)
        if b: break
    if not b: print("BROWSER WOULD NOT START"); sys.exit(2)
    # isolation: desktop storage before/after using the app
    ctx=b.new_context(viewport={"width":390,"height":844},is_mobile=True,has_touch=True,device_scale_factor=2);ctx.route("**/data/ticks.json",tr)
    p=ctx.new_page();errs=[];p.on("pageerror",lambda e:errs.append(str(e)[:160]))
    p.goto("http://127.0.0.1:8765/",wait_until="domcontentloaded");p.wait_for_timeout(4000)
    p.evaluate("()=>{localStorage.setItem('finstr_watchlist',JSON.stringify(['AAPL']));}")
    snap="()=>JSON.stringify(Object.keys(localStorage).sort().filter(k=>!k.startsWith('fsp_')).map(k=>[k,localStorage.getItem(k)]))"
    before=p.evaluate(snap)
    for W in (320,360,390,430):
        p.set_viewport_size({"width":W,"height":800});st["fill"]=False
        p.evaluate("()=>Object.keys(localStorage).filter(k=>k.startsWith('fsp_')).forEach(k=>localStorage.removeItem(k))")
        p.goto(U);p.wait_for_timeout(2500)
        if W==390: p.screenshot(path=f"{OUT}/0welcome.png")
        p.click("#startBtn");p.wait_for_timeout(400)
        res={}
        for t in ["home","maps","screener","portfolio","watchlist"]:
            p.click(f".tabs [data-tab={t}]");p.wait_for_timeout(700);res[t]=p.evaluate(OVF)
            if W in (320,390): p.screenshot(path=f"{OUT}/{W}_{t}.png",full_page=(t!="maps"))
        p.click(".tabs [data-tab=screener]");p.wait_for_timeout(300);p.click("[data-filters]");p.wait_for_timeout(300)
        p.select_option("[data-filter=div]","o2");p.wait_for_timeout(200);fc=p.inner_text("#fcount");res["filters"]=p.evaluate(OVF)
        if W in (320,390): p.screenshot(path=f"{OUT}/{W}_filters.png")
        p.click("#fshow");p.wait_for_timeout(300);p.click(".tbl button.tr");p.wait_for_timeout(1800);res["stock"]=p.evaluate(OVF)
        if W in (320,390): p.screenshot(path=f"{OUT}/{W}_stock.png");p.screenshot(path=f"{OUT}/{W}_stockfull.png",full_page=True)
        box=p.locator("svg.chart").bounding_box();p.mouse.move(box["x"]+box["width"]*0.5,box["y"]+40);p.wait_for_timeout(200)
        if W==390: p.screenshot(path=f"{OUT}/390_cross.png")
        p.click("[data-star]");p.click("[data-trade=buy]");p.wait_for_timeout(300);p.fill("#amt","5000");p.wait_for_timeout(200);res["trade"]=p.evaluate(OVF)
        if W in (320,390): p.screenshot(path=f"{OUT}/{W}_trade.png")
        p.click("#place");p.wait_for_timeout(400);st["fill"]=True;p.reload();p.wait_for_timeout(2500)
        p.click(".tabs [data-tab=portfolio]");p.wait_for_timeout(500);res["port2"]=p.evaluate(OVF)
        if W in (320,390): p.screenshot(path=f"{OUT}/{W}_portfolio_filled.png",full_page=True)
        a=p.evaluate("JSON.parse(localStorage.getItem('fsp_account_v1'))")
        print(W,"filters:",fc,"| cash",a["cash"],[(o['tk'],o['status']) for o in a['orders']])
        print(W,"overflow:",{k:v for k,v in res.items() if v[0]>v[1] or v[2]} or "none")
    p.goto("http://127.0.0.1:8765/",wait_until="domcontentloaded");p.wait_for_timeout(3000)
    after=p.evaluate(snap)
    print("desktop storage unchanged by app:",before==after, "| app keys:",p.evaluate("()=>Object.keys(localStorage).filter(k=>k.startsWith('fsp_'))"))
    print("errors",errs);b.close()
