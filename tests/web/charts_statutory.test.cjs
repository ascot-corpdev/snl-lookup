// Charts on the Statutory view: a subject and four peers over five years (tests/fixtures/charts_statutory.json). Covers
// the measures offered (only one-number-a-year figures that came back); the ranking (order, hand-worked positions, the
// subject's diamond, the figures as labels, n/d listed and never drawn at zero, flipping the order, best first for a
// ratio, another year); the trend against the peer range (the band and median against hand-worked values, a year with
// one peer, a missing subject year, each peer's own line); the scatter (positions, the peers' medians, a company left
// out, choosing the measures); the text tables; the panel from the keyboard and by touch; Download chart as a real PNG
// with its title, year and source, and the SVG when the PNG fails; hostile names kept as text; nothing in browser storage
// and no request made by any chart; Ask Claude told nothing new; one company only; 1440 and 390 wide. Made-up data only.
const OUTDIR=require("path").join(__dirname,"../out"); require("fs").mkdirSync(OUTDIR,{recursive:true});
const { chromium } = require("playwright"); const fs=require("fs"); const path=require("path");
const WEB=path.join(__dirname,"../../web"); const MOCK=fs.readFileSync(__dirname+"/mock-supabase.js","utf8"); const BASE="http://localhost:8123/";
const FIX=n=>JSON.parse(fs.readFileSync(path.join(__dirname,"../fixtures",n),"utf8"));
const STATUS=FIX("web_status.json"), REFS=FIX("web_reference.json"), STAT=FIX("web_statutory.json"), CH=FIX("charts_statutory.json");
const FNS="https://a.supabase.co/functions/v1/";
const CONFIG=`window.SNL_CONFIG={supabaseUrl:"https://a.supabase.co",supabaseAnonKey:"sb_publishable_k",usernameDomain:"snl-lookup.test"};`;
const copy=o=>JSON.parse(JSON.stringify(o));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const near=(a,b)=>a.length===b.length && a.every((v,i)=>Math.abs(+v-b[i])<0.06);
let pass=0, fail=0; const ok=(n,c,x)=>{ if(c) pass++; else { fail++; console.log("FAIL "+n+"  "+JSON.stringify(x)); } };
const CODES="90001, 90002, 90003, 90107, 90201";
const HOSTILE='<img src=x onerror="window.__xss=1">Nonesuch & Co';
const pngSize=buf=>({sig:buf.slice(0,8).toString("hex"), w:buf.readUInt32BE(16), h:buf.readUInt32BE(20)});

(async()=>{
  const b=await chromium.launch(); const errs=[];
  async function open(over={}){
    const width=over.width||1440;
    const ctx=await b.newContext({viewport:{width, height:width<500?844:900}, timezoneId:"UTC", acceptDownloads:true, ...(over.touch?{hasTouch:true, isMobile:true}:{})});
    const p=await ctx.newPage(); p.on("pageerror",e=>errs.push(String(e)));
    await p.clock.setFixedTime(new Date("2026-11-13T12:00:00Z"));
    const t={p, ctx, calls:[], reqs:[], query:()=>copy(CH.query), ...over};
    p.on("request", r=>{ if(!/^(data|blob):/.test(r.url())) t.reqs.push(r.url()); });
    await p.route("**/*",async r=>{ const req=r.request(), u=req.url();
      if(u.startsWith(FNS)){ const fn=u.slice(FNS.length), body=JSON.parse(req.postData()||"{}"); t.calls.push({fn, body});
        const J=(status,o)=>r.fulfill({status,contentType:"application/json",headers:{"access-control-allow-origin":"*"},body:JSON.stringify(o)}).catch(()=>{});
        if(fn==="snl-filings" && body.action==="status") return J(200,{...copy(STATUS), role:"corpdev", statutory:{configured:true}});
        if(fn==="snl-filings" && body.action==="reference") return J(200,REFS);
        if(fn==="snl-chat" && body.action==="status") return J(200,{configured:true, askedToday:1, dailyLimit:20, costToday:0.2, resetsAt:"2026-11-14T00:00:00Z"});
        if(fn==="snl-chat") return J(503,{error:"not_configured", message:"Questions aren't set up yet."});
        if(fn==="snl-profile") return J(200,{configured:true, statutory:{configured:true, mapped:true}, template:null});
        if(fn==="snl-statutory"){
          if(body.action==="status") return J(200, {...copy(STAT.statusMapped), companies:{mapped:true, problem:null}});
          if(body.action==="query") return J(200, {...t.query(body), codes:body.codes});
        }
        return J(400,{error:"bad",message:"Unknown action."}); }
      if(/supabase\.js/.test(u)) return r.fulfill({contentType:"application/javascript",body:MOCK});
      if(/config\.js/.test(u)) return r.fulfill({contentType:"application/javascript",body:CONFIG});
      if(u.startsWith(BASE)) return r.fulfill({contentType:"text/html",body:fs.readFileSync(WEB+"/index.html","utf8")}); return r.fulfill({status:404,body:""});});
    await p.addInitScript(o=>{ window.__opts=o; }, {role:"corpdev"});
    await p.goto(BASE+"#filings"); await p.waitForTimeout(400);
    await p.evaluate(()=>{ location.hash="#statutory"; }); await p.waitForTimeout(350);
    t.txt=async sel=>((await p.textContent(sel).catch(()=>""))||"").replace(/\s+/g," ").trim();
    t.noScroll=async()=>p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth);
    t.until=async (cond, ms=6000)=>{ const end=Date.now()+ms; while(Date.now()<end){ if(await cond()) return true; await p.waitForTimeout(40); } return false; };
    t.show=async (codes=CODES)=>{ await p.fill("#st_codes", codes); await p.click('button[data-act="stat-search"]'); await t.until(async()=>!!(await p.$("#statSource"))); await p.waitForTimeout(80); };
    t.keys=async id=>p.$$eval(`#${id}Svg .chpt`, e=>e.map(x=>x.dataset.k));
    t.attr=async (id, a)=>p.$$eval(`#${id}Svg .chpt`, (e,a)=>e.map(x=>x.getAttribute(a)), a);
    t.opts=async sel=>p.$$eval(`${sel} option`, o=>o.map(x=>x.value));
    t.rows=async sel=>p.$$eval(`${sel} tbody tr`, rs=>rs.map(r=>[...r.cells].map(c=>c.textContent.trim())));
    t.set=async (sel, v)=>{ await p.selectOption(sel, v); await p.waitForTimeout(80); };
    t.download=async click=>{ const [d]=await Promise.all([p.waitForEvent("download"), click()]); return {name:d.suggestedFilename(), buf:fs.readFileSync(await d.path())}; };
    return t;
  }

  // ===== the section and the measures offered =====
  let t=await open(); let p=t.p;
  await t.show();
  const reqs0=t.reqs.length, ask0=await p.evaluate(()=>JSON.stringify(askScreen()));
  ok("a Charts section under the figures, before the source line", (await t.txt("#stChartsH"))==="Charts" && await p.evaluate(()=>{ const c=document.getElementById("stCharts"), s=document.getElementById("statSource"), last=[...document.querySelectorAll(".statblk")].pop(); return !!(c.compareDocumentPosition(s)&Node.DOCUMENT_POSITION_FOLLOWING) && !!(last.compareDocumentPosition(c)&Node.DOCUMENT_POSITION_FOLLOWING); }));
  ok("it names the subject and how it is marked", (await t.txt("#stChartsLead"))==="Calloway Insurance Co is the subject: a diamond, with its name in bold. Its 4 peers are circles. The charts are drawn from the figures above.", await t.txt("#stChartsLead"));
  ok("measures offered: only the one-number-a-year figures that came back, as the view names them, with their units",
    same(await t.opts("#stRankM"), ["surplus","loss_ratio","combined_ratio"]) && same(await p.$$eval("#stRankM option",o=>o.map(x=>x.textContent)), ["Policyholder surplus ($M)","Loss ratio (%)","Combined ratio (%)"]), await t.opts("#stRankM"));
  ok("not a by-line figure, one not mapped, one with an error, one with no rows or only blanks", !(await t.opts("#stRankM")).some(v=>["dpw_by_line","expense_ratio","net_income","npe","rbc_ratio"].includes(v)) && same(await t.opts("#stTrendM"), await t.opts("#stRankM")));

  // ===== ranking =====
  ok("ranking: policyholder surplus in the latest year, largest first", (await p.inputValue("#stRankM"))==="surplus" && (await p.inputValue("#stRankY"))==="2025" && same(await t.keys("stRank"), ["90107","90001","90002","90201"]), await t.keys("stRank"));
  // hand-worked: the axis 0 to $1,500M from x=300 to x=1150 (850 wide); rows 26 apart from y=25
  ok("each dot on one shared axis at its hand-worked place", near(await t.attr("stRank","data-x"), [999.55, 533.64, 385.0, 345.33]) && near(await t.attr("stRank","data-y"), [25,51,77,103]), await t.attr("stRank","data-x"));
  ok("the axis starts at zero for dollars, in $M", same(await p.$$eval("#stRankSvg > text:not([class])",e=>e.map(x=>x.textContent)), ["$0M","$500M","$1,000M","$1,500M"]));
  ok("each dot labelled with its company and figure", same(await p.$$eval("#stRankSvg text.chname",e=>e.map(x=>x.textContent)), ["Tarrow Mutual Insurance Co","Calloway Insurance Co","Calloway Home Co","Nonesuch Casualty Co"]) && same(await p.$$eval("#stRankSvg text.chval",e=>e.map(x=>x.textContent)), ["$1,235M","$412M","$150M","$80M"]));
  ok("the subject differs by shape and a bold label, not by colour alone", (await p.$eval('#stRankSvg .chpt[data-k="90001"] .chmk',e=>e.tagName))==="path" && (await p.$$eval('#stRankSvg .chpt:not([data-k="90001"]) .chmk',e=>e.map(x=>x.tagName))).every(x=>x==="circle") && (await p.$eval("#stRankSvg text.chname.chsub",e=>e.textContent))==="Calloway Insurance Co" && (await p.$eval("#stRankSvg text.chname.chsub",e=>getComputedStyle(e).fontWeight))==="700");
  ok("a missing figure is listed as n/d under the chart and never drawn at zero", (await t.txt("#stRankNd"))==="Calloway Coastal Co: n/d" && !(await p.$('#stRankSvg .chpt[data-k="90003"]')) && (await t.txt("#stRankNdH"))==="No figure for 2025, so not drawn:");
  ok("an accessible title and description", (await p.textContent("#stRankSvgT"))==="Policyholder surplus in 2025, largest first" && (await p.textContent("#stRankSvgD")).includes("Calloway Insurance Co (subject) $412M") && (await p.textContent("#stRankSvgD")).includes("No figure: Calloway Coastal Co."));
  ok("a short note says what it shows and how many companies", (await t.txt("#stRankNote"))==="Policyholder surplus in 2025 for 4 companies, largest first. Calloway Insurance Co, the subject, is the diamond.", await t.txt("#stRankNote"));
  ok("the text table carries the same figures, n/d last", same(await t.rows("#stRankTbl"), [["1","Tarrow Mutual Insurance Co","$1,235M"],["2","Calloway Insurance Co (subject)","$412M"],["3","Calloway Home Co","$150M"],["4","Nonesuch Casualty Co","$80M"],["","Calloway Coastal Co","n/d"]]), await t.rows("#stRankTbl"));
  await t.set("#stRankO","1");
  ok("the reader can flip the order, and the choice keeps the focus", same(await t.keys("stRank"), ["90201","90002","90001","90107"]) && await p.evaluate(()=>document.activeElement&&document.activeElement.id==="stRankO"));
  await t.set("#stRankO",""); await t.set("#stRankM","combined_ratio");
  ok("a ratio where lower is better: best (lowest) first", same(await t.keys("stRank"), ["90001","90003","90002","90201","90107"]) && same(await p.$$eval("#stRankO option",o=>o.map(x=>x.textContent)), ["Best (lowest) first","Worst (highest) first"]));
  // hand-worked: 93 to 106 gives an axis of 90% to 110% over x=300 to 1150
  ok("ratio dots against hand-worked places, on an axis that says plainly where it starts", near(await t.attr("stRank","data-x"), [427.5, 470, 555, 725, 980]) && (await t.txt("#stRankNote")).endsWith("Combined ratio: the axis starts at 90.0%, not zero.") && (await p.$$eval("#stRankSvg > text:not([class])",e=>e.map(x=>x.textContent)))[0]==="90.0%", await t.attr("stRank","data-x"));
  await t.set("#stRankY","2024");
  ok("another year: only the companies with a figure, the rest listed as n/d", same(await t.keys("stRank"), ["90001","90107"]) && same(await p.$$eval("#stRankNd li",e=>e.map(x=>x.textContent)), ["Calloway Home Co: n/d","Calloway Coastal Co: n/d","Nonesuch Casualty Co: n/d"]));
  ok("years offered are those with a figure, latest first", same(await t.opts("#stRankY"), ["2025","2024","2023","2022","2021"]));
  await t.set("#stRankM","loss_ratio");
  ok("a measure with one year of figures offers that year only, and moves to it", same(await t.opts("#stRankY"), ["2025"]) && (await p.inputValue("#stRankY"))==="2025" && (await t.keys("stRank")).length===5);
  await t.set("#stRankM","surplus");

  // ===== trend against the peer range =====
  ok("trend: the combined ratio by default", (await p.inputValue("#stTrendM"))==="combined_ratio");
  // hand-worked: years at x=70, 312.5, 555, 797.5, 1040; the axis 80% to 120% over y=312 to 14 (298 high)
  ok("the peer range 2021 to 2023 as one shaded band, lowest to highest", (await p.getAttribute('#stTrendSvg .chband[data-from="2021"]',"d"))==="M70.0 88.5L312.5 133.2L555.0 125.8L555.0 200.3L312.5 222.6L70.0 237.5Z", await p.getAttribute('#stTrendSvg .chband[data-from="2021"]',"d"));
  ok("the peers' median as a thin dashed line over the same years", (await p.getAttribute('#stTrendSvg path.chmed[data-from="2021"]',"d"))==="M70.0 163.0L312.5 163.0L555.0 163.0" && (await p.$eval('#stTrendSvg path.chmed',e=>getComputedStyle(e).strokeDasharray))!=="none");
  ok("2024 has one peer only: no band and no median there, and the gap isn't bridged", !(await p.$('#stTrendSvg [data-from="2024"]')) && !(await p.$('#stTrendSvg [data-to="2024"]')) && (await p.$$('#stTrendSvg .chband')).length===2);
  ok("2025 stands alone: a short bar for its range and a tick at its median", same(await p.$eval('#stTrendSvg rect.chband[data-from="2025"]',e=>[e.getAttribute("x"),e.getAttribute("y"),e.getAttribute("height")]), ["1034.0","118.3","89.4"]) && (await p.getAttribute('#stTrendSvg path.chmed[data-from="2025"]',"d"))==="M1030.0 177.9L1050.0 177.9");
  ok("the range and median against hand-worked values, year by year", same(await p.$$eval("#stTrendSvg .chmedpt",e=>e.map(x=>[x.dataset.year,x.dataset.lo,x.dataset.med,x.dataset.hi,x.dataset.n].join(" "))), ["2021 90 100 110 3","2022 92 100 104 4","2023 95 100 105 4","2025 94 98 106 4"]));
  const subjD=await p.getAttribute("#stTrendSvg path.chsubln","d");
  ok("the subject's line breaks at its missing year (2023) rather than joining across", (subjD.match(/M/g)||[]).length===2 && subjD.startsWith("M70.0 200.3L312.5 ") && subjD.includes("M797.5 170.5L1040.0 215.1") && same(await p.$$eval("#stTrendSvg .chsubpt",e=>e.map(x=>x.dataset.year)), ["2021","2022","2024","2025"]), subjD);
  ok("labelled directly: the subject, the peer range and the peer median", same(await p.$$eval("#stTrendSvg text.chlab, #stTrendSvg text.chmedt",e=>e.map(x=>x.textContent).sort()), ["Calloway Insurance Co","Peer median","Peer range (lowest to highest)"]));
  ok("the trend's text table: the subject, the peers' lowest, median and highest, how many peers, and each peer", same((await t.rows("#stTrendTbl")).slice(0,5), [["Calloway Insurance Co (subject)","95.0%","97.0%","n/d","99.0%","93.0%"],["Peer lowest","90.0%","92.0%","95.0%","n/d","94.0%"],["Peer median","100.0%","100.0%","100.0%","n/d","98.0%"],["Peer highest","110.0%","104.0%","105.0%","n/d","106.0%"],["Peers with a figure","3","4","4","1","4"]]) && (await t.rows("#stTrendTbl")).length===9, (await t.rows("#stTrendTbl")).slice(0,5));
  const tn=await t.txt("#stTrendNote");
  ok("the note: full range not quartiles, the thin year, the missing year, where the axis starts", tn.includes("With seven peers or fewer this is the full range, not quartiles.") && tn.includes("2024: fewer than two peers have a figure, so there is no range or median there.") && tn.includes("Calloway Insurance Co has no figure for 2023, so its line breaks there rather than joining across.") && tn.endsWith("Combined ratio: the axis starts at 80.0%, not zero.") && tn.includes("5 companies in all"), tn);
  ok("no peer's own line until asked for", (await p.$$("#stTrendSvg .chpeerln")).length===0);
  await p.check("#stTrendAll"); await p.waitForTimeout(80);
  ok("the tick box shows every peer's own line, faintly", (await p.$$("#stTrendSvg .chpeerln")).length===4 && (await p.$eval("#stTrendSvg .chpeerln",e=>+getComputedStyle(e).strokeOpacity))<0.6 && await p.isChecked("#stTrendAll"));
  await p.uncheck("#stTrendAll"); await p.waitForTimeout(80);
  await t.set("#stTrendM","surplus");
  ok("a dollar trend starts at zero and needs no axis note", (await p.$$eval("#stTrendSvg > text:not([class])",e=>e.map(x=>x.textContent)))[0]==="$0M" && !(await t.txt("#stTrendNote")).includes("not zero"));
  await t.set("#stTrendM","combined_ratio");

  // ===== scatter =====
  ok("scatter: policyholder surplus across, combined ratio up, 2025", (await p.inputValue("#stScatX"))==="surplus" && (await p.inputValue("#stScatYm"))==="combined_ratio" && (await p.inputValue("#stScatYr"))==="2025");
  ok("the measure up can't be the measure across", !(await t.opts("#stScatYm")).includes("surplus"));
  // hand-worked: across $0M to $1,500M over x=90 to 1030; up 90% to 110% over y=412 to 30
  const sk=await p.$$eval("#stScatSvg .chpt",e=>Object.fromEntries(e.map(x=>[x.dataset.k,[+x.dataset.x,+x.dataset.y]])));
  ok("each company a dot at its hand-worked place; the one with a missing figure left out", same(Object.keys(sk).sort(), ["90001","90002","90107","90201"]) && near([sk["90001"][0],sk["90001"][1],sk["90107"][0],sk["90107"][1],sk["90201"][0],sk["90201"][1]], [348.37,354.7,863.62,106.4,140.13,221.0]), sk);
  ok("dashed lines at the peers' medians on each axis, labelled", same(await p.$$eval("#stScatSvg .chmedln",e=>e.map(x=>x.dataset.med+" "+x.dataset.v)), ["x 150000000","y 100"]) && same(await p.$$eval("#stScatSvg text.chmedt",e=>e.map(x=>x.textContent)), ["Peer median: $150M","Peer median: 100.0%"]));
  ok("every dot labelled, the subject in bold", same(await p.$$eval("#stScatSvg text.chlab",e=>e.map(x=>x.textContent).sort()), ["Calloway Home Co","Calloway Insurance Co","Nonesuch Casualty Co","Tarrow Mutual Insurance Co"]) && (await p.$eval("#stScatSvg text.chlab.chsub",e=>e.textContent))==="Calloway Insurance Co");
  ok("the axes are titled with their units", same(await p.$$eval("#stScatSvg text.chaxt",e=>e.map(x=>x.textContent)), ["Combined ratio (%)","Policyholder surplus ($M)"]));
  ok("the note counts the companies and names the one left out", (await t.txt("#stScatNote")).startsWith("Combined ratio (up) against policyholder surplus (across) in 2025, one dot a company: 4 companies.") && (await t.txt("#stScatNote")).includes("Left out, with no figure for one of the two in 2025: Calloway Coastal Co."), await t.txt("#stScatNote"));
  ok("the scatter's text table: each company's two figures, the one left out as n/d, and the peer medians", same(await t.rows("#stScatTbl"), [["Calloway Insurance Co (subject)","$412M","93.0%"],["Calloway Home Co","$150M","96.0%"],["Tarrow Mutual Insurance Co","$1,235M","106.0%"],["Nonesuch Casualty Co","$80M","100.0%"],["Calloway Coastal Co","n/d","94.0%"],["Peer median","$150M","100.0%"]]), await t.rows("#stScatTbl"));
  await t.set("#stScatYm","loss_ratio");
  ok("the reader picks the two measures", (await p.$$eval("#stScatSvg text.chaxt",e=>e.map(x=>x.textContent)))[0]==="Loss ratio (%)" && (await p.$$("#stScatSvg .chpt")).length===4);
  await t.set("#stScatX","combined_ratio");
  ok("both ratios: every company drawn, and the years where both exist offered", (await p.$$("#stScatSvg .chpt")).length===5 && same(await t.opts("#stScatYr"), ["2025"]));
  await t.set("#stScatX","surplus"); await t.set("#stScatYm","combined_ratio");

  // ===== the panel from the keyboard =====
  await p.focus("#stRankP0"); await p.waitForTimeout(60);
  ok("a dot reached from the keyboard shows the small panel", await p.isVisible("#stRankTip") && (await t.txt("#stRankTip"))==="Tarrow Mutual Insurance Co Policyholder surplus, 2025: $1,235M 1 of 4 on this chart", await t.txt("#stRankTip"));
  await p.keyboard.press("ArrowDown"); await p.waitForTimeout(60);
  ok("the arrow keys move to the next dot", await p.evaluate(()=>document.activeElement.id==="stRankP1") && (await t.txt("#stRankTip")).startsWith("Calloway Insurance Co (subject)"));
  await p.keyboard.press("Escape"); await p.waitForTimeout(40);
  ok("Escape hides it", await p.isHidden("#stRankTip"));
  await p.focus('#stTrendSvg .chmedpt[data-year="2021"]'); await p.waitForTimeout(60);
  ok("the peer range for a year from the keyboard", (await t.txt("#stTrendTip"))==="Peers, 2021 Lowest: 90.0% Median: 100.0% Highest: 110.0% 3 peers with a figure", await t.txt("#stTrendTip"));
  await p.hover('#stScatSvg .chpt[data-k="90107"]'); await p.waitForTimeout(60);
  ok("and on hover", (await t.txt("#stScatTip"))==="Tarrow Mutual Insurance Co Policyholder surplus: $1,235M Combined ratio: 106.0%", await t.txt("#stScatTip"));
  await p.mouse.move(0,0); await p.waitForTimeout(40);
  ok("every mark can be reached with Tab", await p.$$eval("#stCharts .chpt", e=>e.every(x=>x.getAttribute("tabindex")==="0")));

  // ===== Download chart =====
  const png=await t.download(()=>p.click("#stRankPng"));
  const ps=pngSize(png.buf);
  ok("Download chart gives a real PNG, named as the view's exports are", png.name==="snl-statutory-chart-ranking-surplus-2025-2026-11-13.png" && ps.sig==="89504e470d0a1a0a" && ps.w===1272 && ps.h>200 && png.buf.length>5000, [png.name, ps, png.buf.length]);
  const pic=await p.evaluate(()=>chPicture("stRank").xml);
  ok("the picture carries the title, the year and the source line", pic.includes("Policyholder surplus in 2025, largest first") && pic.includes("Calloway Insurance Co and 4 peers.") && pic.includes("Source: S&amp;P Global Market Intelligence statutory data, fetched"), pic.slice(0,400));
  const tp=await t.download(()=>p.click("#stTrendPng"));
  ok("the trend's PNG", tp.name==="snl-statutory-chart-trend-combined_ratio-2021-2025-2026-11-13.png" && pngSize(tp.buf).sig==="89504e470d0a1a0a");
  const sp=await t.download(()=>p.click("#stScatPng"));
  ok("the scatter's PNG", sp.name==="snl-statutory-chart-scatter-surplus-combined_ratio-2025-2026-11-13.png" && pngSize(sp.buf).sig==="89504e470d0a1a0a");
  await p.evaluate(()=>{ HTMLCanvasElement.prototype.toBlob=function(cb){ cb(null); }; });
  await p.click("#stScatPng"); await p.waitForTimeout(300);
  ok("when the PNG can't be drawn, it says so and offers the SVG", (await t.txt("#stScatFail"))==="This browser couldn't draw the chart as a picture. Download it as an SVG instead: it opens in a web browser and in most slide and drawing programs.Download SVG" && await p.evaluate(()=>document.activeElement.id==="stScatFail"));
  const svg=await t.download(()=>p.click('#stScatFail [data-act="ch-svg"]'));
  ok("the SVG download holds the chart with its title and source", svg.name==="snl-statutory-chart-scatter-surplus-combined_ratio-2025-2026-11-13.svg" && svg.buf.toString().startsWith("<svg") && svg.buf.toString().includes("Combined ratio against policyholder surplus, 2025") && svg.buf.toString().includes("Source: "));

  // ===== nothing kept, nothing sent =====
  ok("no request was made by any chart", t.reqs.length===reqs0, t.reqs.slice(reqs0));
  ok("nothing about the charts is kept in browser storage", await p.evaluate(()=>!/Calloway|Tarrow|Nonesuch|surplus|ratio/i.test(JSON.stringify({...localStorage})+JSON.stringify({...sessionStorage}))));
  ok("Ask Claude is told nothing new", (await p.evaluate(()=>JSON.stringify(askScreen())))===ask0);
  ok("no em dash in the charts", !/\u2014/.test(await t.txt("#stCharts")));
  await p.screenshot({path:path.join(OUTDIR,"charts-statutory-1440.png"), fullPage:true});
  ok("no sideways scroll at 1440", await t.noScroll());
  ok("no page errors", errs.length===0, errs);
  await t.ctx.close();

  // ===== one company only: no charts =====
  t=await open({query:()=>({...copy(CH.query), entities:[copy(CH.query.entities[0])], fields:copy(CH.query.fields).map(f=>({...f, rows:(f.rows||[]).filter(r=>r.code==="90001")}))})}); p=t.p;
  await t.show("90001");
  ok("with one company there is nothing to compare, so no Charts section", !(await p.$("#stCharts")) && !!(await p.$(".statblk")));
  await t.ctx.close();

  // ===== hostile names, 390 wide, touch =====
  const hostile=()=>{ const q=copy(CH.query); q.entities.find(e=>e.code==="90201").name=HOSTILE; return q; };
  t=await open({width:390, touch:true, query:hostile}); p=t.p;
  await t.show();
  ok("hostile names are kept as text in every chart", (await p.$$eval("#stCharts text",e=>e.map(x=>x.textContent))).some(x=>x.startsWith("<img src=x")) && !(await p.$("#stCharts img")) && await p.evaluate(()=>window.__xss===undefined) && (await p.getAttribute('#stScatSvg .chpt[data-k="90201"]',"aria-label")).startsWith(HOSTILE));
  ok("390 wide: the charts are drawn narrow, and fit with no sideways scroll", same(await p.$$eval("#stCharts svg.chsvg",e=>e.map(x=>x.getAttribute("viewBox").split(" ")[2])), ["360","360","360"]) && await t.noScroll() && await p.$$eval("#stCharts svg.chsvg",e=>e.every(x=>x.getBoundingClientRect().right<=window.innerWidth)), await p.evaluate(()=>[document.documentElement.scrollWidth, innerWidth]));
  ok("390 wide: the trend has a key under it in place of labels at the side", (await t.txt("#stTrendKey"))==="Calloway Insurance Co Peer range (lowest to highest) Peer median" && (await p.$$("#stTrendSvg text.chlab")).length===0);
  await p.tap('#stScatSvg .chpt[data-k="90107"]'); await p.waitForTimeout(80);
  ok("a tap shows the small panel, where there is no hover", await p.isVisible("#stScatTip") && (await t.txt("#stScatTip")).startsWith("Tarrow Mutual Insurance Co"));
  await p.click("#stRankFig summary"); await p.waitForTimeout(60);
  ok("390 wide: the text table opens inside its own box", await t.noScroll() && (await t.rows("#stRankTbl")).length===5);
  const np=await t.download(()=>p.click("#stRankPng"));
  ok("390 wide: the PNG is drawn at twice the size so it stays sharp", pngSize(np.buf).w===784 && pngSize(np.buf).sig==="89504e470d0a1a0a", pngSize(np.buf));
  await p.screenshot({path:path.join(OUTDIR,"charts-statutory-390.png"), fullPage:true});
  ok("no page errors at 390", errs.length===0, errs);
  await t.ctx.close();

  await b.close();
  console.log(`${pass} passed, ${fail} failed`); process.exit(fail?1:0);
})().catch(e=>{ console.error(e); process.exit(1); });
