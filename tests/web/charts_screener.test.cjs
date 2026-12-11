// Charts on the Screener's results (tests/fixtures/charts_screener.json, and 500 generated rows): the ranking (any
// numeric column, top 10, 30 or 50, hand-worked positions, a row with no figure left out and counted); the scatter
// (log scale by default for premium with hand-worked positions, non-positive figures counted, switching to linear,
// medians, labels only for the dot in hand); selection linked both ways with the results table; keyboard (one tab stop,
// arrow keys, Enter) and touch; 500 dots; the text tables; hostile names kept as text; Download chart as a real PNG;
// nothing in browser storage, no request made by any chart, Ask Claude still told nothing; 1440 and 390 wide.
// Every company, code and figure is made up.
const OUTDIR=require("path").join(__dirname,"../out"); require("fs").mkdirSync(OUTDIR,{recursive:true});
const { chromium } = require("playwright"); const fs=require("fs"); const path=require("path");
const WEB=path.join(__dirname,"../../web"); const MOCK=fs.readFileSync(__dirname+"/mock-supabase.js","utf8"); const BASE="http://localhost:8123/";
const FIX=n=>JSON.parse(fs.readFileSync(path.join(__dirname,"../fixtures",n),"utf8"));
const STATUS=FIX("web_status.json"), REFS=FIX("web_reference.json"), STAT=FIX("web_statutory.json"), SC=FIX("screener_answers.json"), CH=FIX("charts_screener.json");
const FNS="https://a.supabase.co/functions/v1/";
const CONFIG=`window.SNL_CONFIG={supabaseUrl:"https://a.supabase.co",supabaseAnonKey:"sb_publishable_k",usernameDomain:"snl-lookup.test"};`;
const copy=o=>JSON.parse(JSON.stringify(o));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const near=(a,b)=>a.length===b.length && a.every((v,i)=>Math.abs(+v-b[i])<0.06);
let pass=0, fail=0; const ok=(n,c,x)=>{ if(c) pass++; else { fail++; console.log("FAIL "+n+"  "+JSON.stringify(x)); } };
const STATUS_MAPPED={...copy(STAT.statusMapped), companies:{mapped:true, problem:null}, screen:copy(SC.screenStatus)};
const J200=o=>({status:200, body:o});
const HOSTILE='<script>window.__xss=1</script>Nonesuch Odd Co';
const pngSize=buf=>({sig:buf.slice(0,8).toString("hex"), w:buf.readUInt32BE(16), h:buf.readUInt32BE(20)});
function big(){   // 500 made-up companies, premium $1M to $500M
  const a=copy(CH.answer), rows=[];
  for(let i=1;i<=500;i++) rows.push({code:String(80000+i), name:`Nonesuch Test Co ${i}`, premium:i*1e6, focus:i%100, combined_ratio:80+(i%40), surplus:i*2e6, groupCode:null, groupName:null});
  return {...a, rows, total:500, limit:500};
}

(async()=>{
  const b=await chromium.launch(); const errs=[];
  async function open(over={}){
    const width=over.width||1440;
    const ctx=await b.newContext({viewport:{width, height:width<500?844:900}, timezoneId:"UTC", acceptDownloads:true, ...(over.touch?{hasTouch:true, isMobile:true}:{})});
    const p=await ctx.newPage(); p.on("pageerror",e=>errs.push(String(e)));
    await p.clock.setFixedTime(new Date("2026-11-13T12:00:00Z"));
    const t={p, ctx, calls:[], reqs:[], screen:()=>J200(copy(CH.answer)), ...over};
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
          if(body.action==="status") return J(200, copy(STATUS_MAPPED));
          if(body.action==="screen-lines") return J(200,{year:2025, lines:["Commercial auto","Homeowners"], cut:false});
          if(body.action==="screen"){ const a=t.screen(body); return J(a.status, a.body); }
        }
        return J(400,{error:"bad",message:"Unknown action."}); }
      if(/supabase\.js/.test(u)) return r.fulfill({contentType:"application/javascript",body:MOCK});
      if(/config\.js/.test(u)) return r.fulfill({contentType:"application/javascript",body:CONFIG});
      if(u.startsWith(BASE)) return r.fulfill({contentType:"text/html",body:fs.readFileSync(WEB+"/index.html","utf8")}); return r.fulfill({status:404,body:""});});
    await p.addInitScript(o=>{ window.__opts=o; }, {role:"corpdev"});
    await p.goto(BASE+"#filings"); await p.waitForTimeout(400);
    await p.evaluate(()=>{ location.hash="#screener"; }); await p.waitForTimeout(350);
    t.txt=async sel=>((await p.textContent(sel).catch(()=>""))||"").replace(/\s+/g," ").trim();
    t.noScroll=async()=>p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth);
    t.until=async (cond, ms=6000)=>{ const end=Date.now()+ms; while(Date.now()<end){ if(await cond()) return true; await p.waitForTimeout(40); } return false; };
    t.go=async ()=>{ await t.until(async()=>!!(await p.$("#scGo"))); await p.click("#scGo"); await t.until(async()=>!!(await p.$("#scTable"))); await p.waitForTimeout(120); };
    t.keys=async id=>p.$$eval(`#${id}Svg .chpt`, e=>e.map(x=>x.dataset.k));
    t.attr=async (id, a)=>p.$$eval(`#${id}Svg .chpt`, (e,a)=>e.map(x=>x.getAttribute(a)), a);
    t.dot=async (id, k)=>p.$eval(`#${id}Svg .chpt[data-k="${k}"]`, x=>[+x.dataset.x, +x.dataset.y]);
    t.rows=async sel=>p.$$eval(`${sel} tbody tr`, rs=>rs.map(r=>[...r.cells].map(c=>c.textContent.trim())));
    t.set=async (sel, v)=>{ await p.selectOption(sel, v); await p.waitForTimeout(100); };
    t.marked=async ()=>p.$$eval("#scTable tbody tr.chon", e=>e.map(x=>x.dataset.code));
    t.download=async click=>{ const [d]=await Promise.all([p.waitForEvent("download"), click()]); return {name:d.suggestedFilename(), buf:fs.readFileSync(await d.path())}; };
    t.inView=async sel=>p.$eval(sel, e=>{ const r=e.getBoundingClientRect(); return r.top>=0 && r.bottom<=innerHeight; });
    return t;
  }

  // ===== the charts above the results table =====
  let t=await open(); let p=t.p;
  await t.go();
  const reqs0=t.reqs.length;
  ok("two charts above the results table", same(await p.$$eval("#scCharts .chblk h3",e=>e.map(x=>x.textContent)), ["Ranking","Scatter of two figures"]) && await p.evaluate(()=>!!(document.getElementById("scCharts").compareDocumentPosition(document.getElementById("scTable"))&Node.DOCUMENT_POSITION_FOLLOWING)));
  ok("the results table itself is as before", same(await p.$$eval("#scTable tbody tr td:first-child .t1",e=>e.map(x=>x.textContent)), CH.answer.rows.map(r=>r.name)));
  // ===== ranking =====
  ok("ranking: any numeric column shown, premium in view by default, the top 30", same(await p.$$eval("#scRankC option",o=>o.map(x=>x.value)), ["premium","focus","combined_ratio","surplus"]) && (await p.inputValue("#scRankC"))==="premium" && same(await p.$$eval("#scRankN option",o=>o.map(x=>x.textContent)), ["Top 10","Top 30","Top 50"]) && (await p.inputValue("#scRankN"))==="30");
  ok("largest first", same(await t.keys("scRank"), ["92001","91001","93001","91002","91003","94001","95001"]));
  // hand-worked: 0 to $300M over x=300 to 1150
  ok("each dot at its hand-worked place on an axis from zero", near(await t.attr("scRank","data-x"), [1008.33, 640, 455.83, 385, 322.67, 305.67, 300]) && (await p.$$eval("#scRankSvg > text:not([class])",e=>e.map(x=>x.textContent)))[0]==="$0M", await t.attr("scRank","data-x"));
  ok("labelled with the company and its figure", same(await p.$$eval("#scRankSvg text.chval",e=>e.map(x=>x.textContent)), ["$250M","$120M","$55M","$30M","$8.0M","$2.0M","$0M"]));
  await t.set("#scRankC","combined_ratio");
  ok("a row with no figure for the column is left out and counted", same(await t.keys("scRank"), ["94001","91002","95001","92001","91001","93001"]) && (await t.txt("#scRankNote")).includes("1 company has no figure for it and is left out."), await t.txt("#scRankNote"));
  await t.set("#scRankO","1");
  ok("the order can be flipped", (await t.keys("scRank"))[0]==="93001");
  await t.set("#scRankO",""); await t.set("#scRankC","premium");
  ok("the ranking's text table", same((await t.rows("#scRankTbl"))[0], ["1","Tarrow Mutual Insurance Co","92001","$250M"]) && (await t.rows("#scRankTbl")).length===7);

  // ===== scatter: log scale by default for premium =====
  ok("scatter: premium in view across on a log scale, combined ratio up", (await p.inputValue("#scScatX"))==="premium" && (await p.inputValue("#scScatYm"))==="combined_ratio" && await p.isChecked("#scScatLogX") && !(await p.$("#scScatLogY")));
  ok("log ticks are powers of ten", same(await p.$$eval("#scScatSvg > text:not([class])",e=>e.map(x=>x.textContent)).then(a=>a.slice(0,4)), ["$1.0M","$10M","$100M","$1,000M"]));
  // hand-worked: across log10 6 to 9 over x=90 to 1070; up 80% to 130% over y=412 to 30
  ok("dots at hand-worked places on the log scale", near(await t.dot("scScat","92001"), [873.33, 274.48]) && near(await t.dot("scScat","94001"), [188.33, 106.4]) && near(await t.dot("scScat","93001"), [658.52, 350.88]), [await t.dot("scScat","92001"), await t.dot("scScat","94001")]);
  ok("a row with no figure, and a premium of zero (which a log scale can't draw), are left out and counted", same((await t.keys("scScat")).sort(), ["91001","91002","92001","93001","94001"]) && (await t.txt("#scScatNote")).includes("Left out: 1 company has no figure for combined ratio; 1 company has a figure of zero or less, which a log scale can't draw."), await t.txt("#scScatNote"));
  ok("medians as in the Statutory scatter, dashed and labelled", same(await p.$$eval("#scScatSvg .chmedln",e=>e.map(x=>x.dataset.med+" "+x.dataset.v)), ["x 55000000","y 98"]) && same(await p.$$eval("#scScatSvg text.chmedt",e=>e.map(x=>x.textContent)), ["Median: $55M","Median: 98.0%"]));
  ok("no names on the dots until one is in hand", (await p.$$("#scScatSvg text.chlab")).length===0 && (await p.$$("#scScatSvg text.chhov")).length===0);
  ok("the axis says it is a log scale, and so does the note", (await p.$$eval("#scScatSvg text.chaxt",e=>e.map(x=>x.textContent)))[1]==="Premium in view ($M), log scale" && (await t.txt("#scScatNote")).includes("Premium in view is on a log scale"));
  await p.uncheck("#scScatLogX"); await p.waitForTimeout(100);
  ok("switched to a linear scale: from zero, and the zero premium is drawn", !(await p.isChecked("#scScatLogX")) && (await p.$$eval("#scScatSvg > text:not([class])",e=>e.map(x=>x.textContent)))[0]==="$0M" && !!(await p.$('#scScatSvg .chpt[data-k="95001"]')) && !(await t.txt("#scScatNote")).includes("log scale"));
  await p.check("#scScatLogX"); await p.waitForTimeout(100);
  await t.set("#scScatYm","surplus");
  ok("a dollar axis up can go on a log scale too", !!(await p.$("#scScatLogY")) && !(await p.isChecked("#scScatLogY")));
  await t.set("#scScatYm","combined_ratio");
  ok("the scatter's text table", same((await t.rows("#scScatTbl")).map(r=>r[0]).sort(), ["Calloway Home Co","Calloway Insurance Co","Nonesuch Casualty Co","Nonesuch Indemnity Co","Tarrow Mutual Insurance Co"]));

  // ===== hover, selection linked with the table =====
  await p.hover('#scScatSvg .chpt[data-k="91001"]'); await p.waitForTimeout(80);
  ok("hover: the dot's name as a label and the small panel", (await p.$$eval("#scScatSvg text.chhov",e=>e.map(x=>x.textContent))).join()==="Calloway Insurance Co" && (await t.txt("#scScatTip"))==="Calloway Insurance Co Premium in view: $120M Combined ratio: 95.0%", await t.txt("#scScatTip"));
  await p.mouse.move(0,0); await p.waitForTimeout(60);
  ok("the label goes when the pointer leaves", (await p.$$("#scScatSvg text.chhov")).length===0 && await p.isHidden("#scScatTip"));
  await p.click('#scScatSvg .chpt[data-k="93001"]'); await p.waitForTimeout(300);
  ok("clicking a dot highlights its table row and scrolls to it", same(await t.marked(), ["93001"]) && await t.inView('#scTable tr[data-code="93001"]'));
  ok("and the dot is marked and named on both charts", (await p.$$eval("#scScatSvg text.chsel",e=>e.map(x=>x.textContent))).join()==="Nonesuch Casualty Co" && !!(await p.$('#scScatSvg .chpt.chon[data-k="93001"]')) && !!(await p.$('#scRankSvg .chpt.chon[data-k="93001"]')) && (await p.$$("#scScatSvg .chring")).length===1);
  ok("a line above the charts says which company is marked, with Clear", (await t.txt("#scChSel"))==="Marked on the charts and in the table: Nonesuch Casualty Co Clear");
  await p.click('#scTable tr[data-code="91002"] td.num'); await p.waitForTimeout(150);
  ok("selecting a row marks its dot instead", same(await t.marked(), ["91002"]) && !!(await p.$('#scScatSvg .chpt.chon[data-k="91002"]')) && !(await p.$('#scScatSvg .chpt.chon[data-k="93001"]')));
  await p.click('#scTable tr[data-code="91002"] td.num'); await p.waitForTimeout(150);
  ok("clicking the row again unmarks it", same(await t.marked(), []) && !(await p.$("#scScatSvg .chpt.chon")) && !(await p.$("#scChSel")));
  await p.click('#scTable tr[data-code="91003"] td.num'); await p.waitForTimeout(150);
  ok("a row with no dot can still be marked in the table; the chart has nothing to mark", same(await t.marked(), ["91003"]) && !(await p.$("#scScatSvg .chpt.chon")));
  await p.click('#scChSel [data-act="ch-clear"]'); await p.waitForTimeout(100);
  ok("Clear unmarks it", same(await t.marked(), []));
  ok("the buttons in a row still do their own job", (await p.$$('#scTable tr[data-code="91001"] [data-act="sc-open"]')).length===3);
  await p.click('#scRankSvg .chpt[data-k="94001"]'); await p.waitForTimeout(300);
  ok("a dot on the ranking marks its row too", same(await t.marked(), ["94001"]) && await t.inView('#scTable tr[data-code="94001"]'));
  await p.click('#scChSel [data-act="ch-clear"]'); await p.waitForTimeout(100);

  // ===== keyboard =====
  ok("the scatter is one tab stop, not one per dot", (await p.$$('#scScatSvg .chpt[tabindex="0"]')).length===1 && (await p.getAttribute('#scScatSvg .chpt[tabindex="0"]',"data-k"))==="94001");
  await p.focus('#scScatSvg .chpt[tabindex="0"]'); await p.waitForTimeout(60);
  ok("a dot reached from the keyboard is named and shows the panel", (await p.$$eval("#scScatSvg text.chhov",e=>e.map(x=>x.textContent))).join()==="Nonesuch Indemnity Co" && await p.isVisible("#scScatTip"));
  await p.keyboard.press("ArrowRight"); await p.waitForTimeout(60);
  ok("the arrow keys move to the next dot across", await p.evaluate(()=>document.activeElement.dataset.k)==="91002" && (await p.$$('#scScatSvg .chpt[tabindex="0"]')).length===1);
  await p.keyboard.press("End"); await p.waitForTimeout(60);
  ok("End goes to the last", await p.evaluate(()=>document.activeElement.dataset.k)==="92001");
  await p.keyboard.press("Enter"); await p.waitForTimeout(300);
  ok("Enter marks the dot and its row, and the focus stays on the dot", same(await t.marked(), ["92001"]) && await p.evaluate(()=>document.activeElement.dataset.k==="92001" && document.activeElement.closest("#scScatSvg")!==null));
  await p.click('#scChSel [data-act="ch-clear"]'); await p.waitForTimeout(100);

  // ===== Download chart =====
  const png=await t.download(()=>p.click("#scScatPng"));
  ok("Download chart gives a real PNG, named as the Screener's exports are", png.name==="snl-screen-chart-scatter-premium-combined_ratio-2025-2026-11-13.png" && pngSize(png.buf).sig==="89504e470d0a1a0a" && pngSize(png.buf).w===1272 && png.buf.length>5000, [png.name, pngSize(png.buf)]);
  const pic=await p.evaluate(()=>chPicture("scScat").xml);
  ok("with the title, year and source in the picture", pic.includes("Combined ratio against premium in view, 2025") && pic.includes("Source: S&amp;P Global Market Intelligence statutory data, as filed, fetched"));
  const rp=await t.download(()=>p.click("#scRankPng"));
  ok("the ranking's PNG", rp.name==="snl-screen-chart-ranking-premium-2025-2026-11-13.png" && pngSize(rp.buf).sig==="89504e470d0a1a0a");

  // ===== nothing kept, nothing sent =====
  ok("no request was made by any chart", t.reqs.length===reqs0, t.reqs.slice(reqs0));
  ok("nothing about the charts is kept in browser storage", await p.evaluate(()=>!/Calloway|Tarrow|Nonesuch|premium|92001/i.test(JSON.stringify({...localStorage})+JSON.stringify({...sessionStorage}))));
  ok("Ask Claude is still told nothing about this view", await p.evaluate(()=>askScreen()===null));
  ok("no em dash in the charts", !/\u2014/.test(await t.txt("#scCharts")));
  await p.screenshot({path:path.join(OUTDIR,"charts-screener-1440.png"), fullPage:true});
  ok("no sideways scroll at 1440", await t.noScroll());
  ok("no page errors", errs.length===0, errs);
  await t.ctx.close();

  // ===== 500 dots =====
  t=await open({screen:()=>J200(big())}); p=t.p;
  await t.go();
  ok("500 rows: every one a dot on the scatter", (await p.$$("#scScatSvg .chpt")).length===500 && await p.$eval("#scScatSvg",e=>e.classList.contains("chdense")));
  ok("500 dots stay readable: no names drawn, one tab stop", (await p.$$("#scScatSvg text.chlab")).length===0 && (await p.$$('#scScatSvg .chpt[tabindex="0"]')).length===1);
  ok("the ranking shows the top 30 by default", (await p.$$("#scRankSvg .chpt")).length===30 && (await t.keys("scRank"))[0]==="80500");
  await t.set("#scRankN","50");
  ok("or the top 50", (await p.$$("#scRankSvg .chpt")).length===50);
  await t.set("#scRankN","10");
  ok("or the top 10", (await p.$$("#scRankSvg .chpt")).length===10 && (await t.rows("#scRankTbl")).length===10);
  await p.click('#scScatSvg .chpt[data-k="80250"]'); await p.waitForTimeout(400);
  ok("a dot among 500 finds its row", same(await t.marked(), ["80250"]) && await t.inView('#scTable tr[data-code="80250"]'));
  ok("no page errors with 500", errs.length===0, errs);
  await t.ctx.close();

  // ===== hostile names, 390 wide, touch =====
  t=await open({width:390, touch:true, screen:()=>{ const a=copy(CH.answer); a.rows[1].name=HOSTILE; return J200(a); }}); p=t.p;
  await t.go();
  await p.tap('#scScatSvg .chpt[data-k="91001"]'); await p.waitForTimeout(300);
  ok("a tap marks the dot, names it and finds its row", same(await t.marked(), ["91001"]) && (await p.$$eval("#scScatSvg text.chsel",e=>e.map(x=>x.textContent))).join().startsWith("<script>"));
  ok("hostile names are kept as text", (await p.$$eval("#scCharts text",e=>e.map(x=>x.textContent))).some(x=>x.startsWith("<script>")) && !(await p.$("#scCharts script")) && await p.evaluate(()=>window.__xss===undefined) && (await t.txt("#scChSel")).includes(HOSTILE));
  await p.focus('#scScatSvg .chpt[data-k="91001"]'); await p.waitForTimeout(60);
  ok("and in the label drawn for the dot in hand", (await p.$$eval("#scScatSvg text.chhov",e=>e.map(x=>x.textContent))).join()===HOSTILE && await p.evaluate(()=>window.__xss===undefined));
  ok("390 wide: the charts are drawn narrow and fit, with no sideways scroll", same(await p.$$eval("#scCharts svg.chsvg",e=>e.map(x=>x.getAttribute("viewBox").split(" ")[2])), ["360","360"]) && await t.noScroll() && await p.$$eval("#scCharts svg.chsvg",e=>e.every(x=>x.getBoundingClientRect().right<=window.innerWidth)), await p.evaluate(()=>[document.documentElement.scrollWidth, innerWidth]));
  ok("390 wide: the choices wrap inside the page", await p.$$eval("#scCharts .chctl select",e=>e.every(x=>x.getBoundingClientRect().right<=window.innerWidth)));
  await p.screenshot({path:path.join(OUTDIR,"charts-screener-390.png"), fullPage:true});
  ok("no page errors at 390", errs.length===0, errs);
  await t.ctx.close();

  await b.close();
  console.log(`${pass} passed, ${fail} failed`); process.exit(fail?1:0);
})().catch(e=>{ console.error(e); process.exit(1); });
