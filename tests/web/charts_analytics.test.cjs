// Charts on Analytics (Top carriers): the line chart now draws with the shared chart helpers and is otherwise as before
// (its own suite, analytics.test.cjs, pins it unchanged); a scatter of earned premium (log scale) against loss ratio for
// the carriers listed, placed between the line chart and the ranked table: hand-worked positions, medians, carriers left
// out and counted, the label only for the dot in hand, keyboard, Download chart as a real PNG, no request made, nothing
// stored, 390 wide. Every company, code and figure is made up (tests/fixtures/analytics_carriers.json).
const OUTDIR=require("path").join(__dirname,"../out"); require("fs").mkdirSync(OUTDIR,{recursive:true});
const { chromium } = require("playwright"); const fs=require("fs"); const path=require("path");
const WEB=path.join(__dirname,"../../web"); const MOCK=fs.readFileSync(__dirname+"/mock-supabase.js","utf8"); const BASE="http://localhost:8123/";
const FIX=n=>JSON.parse(fs.readFileSync(path.join(__dirname,"../fixtures",n),"utf8"));
const STATUS=FIX("web_status.json"), REFS=FIX("web_reference.json"), STAT=FIX("web_statutory.json"), TC=FIX("analytics_carriers.json");
const FNS="https://a.supabase.co/functions/v1/";
const CONFIG=`window.SNL_CONFIG={supabaseUrl:"https://a.supabase.co",supabaseAnonKey:"sb_publishable_k",usernameDomain:"snl-lookup.test"};`;
const copy=o=>JSON.parse(JSON.stringify(o));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const near=(a,b)=>a.length===b.length && a.every((v,i)=>Math.abs(+v-b[i])<0.06);
let pass=0, fail=0; const ok=(n,c,x)=>{ if(c) pass++; else { fail++; console.log("FAIL "+n+"  "+JSON.stringify(x)); } };
const STATUS_MAPPED={...copy(STAT.statusMapped), companies:{mapped:true, problem:null}, carriers:copy(TC.carriersStatus)};
const pngSize=buf=>({sig:buf.slice(0,8).toString("hex"), w:buf.readUInt32BE(16), h:buf.readUInt32BE(20)});

(async()=>{
  const b=await chromium.launch(); const errs=[];
  async function open(over={}){
    const width=over.width||1440;
    const ctx=await b.newContext({viewport:{width, height:width<500?844:900}, timezoneId:"UTC", acceptDownloads:true}); const p=await ctx.newPage(); p.on("pageerror",e=>errs.push(String(e)));
    await p.clock.setFixedTime(new Date("2026-11-13T12:00:00Z"));
    const t={p, ctx, reqs:[]};
    p.on("request", r=>{ if(!/^(data|blob):/.test(r.url())) t.reqs.push(r.url()); });
    await p.route("**/*",async r=>{ const req=r.request(), u=req.url();
      if(u.startsWith(FNS)){ const fn=u.slice(FNS.length), body=JSON.parse(req.postData()||"{}");
        const J=(status,o)=>r.fulfill({status,contentType:"application/json",headers:{"access-control-allow-origin":"*"},body:JSON.stringify(o)}).catch(()=>{});
        if(fn==="snl-filings" && body.action==="status") return J(200,{...copy(STATUS), role:"reader", statutory:{configured:true}});
        if(fn==="snl-filings" && body.action==="reference") return J(200,REFS);
        if(fn==="snl-chat" && body.action==="status") return J(200,{configured:true, askedToday:1, dailyLimit:20, costToday:0.2, resetsAt:"2026-11-14T00:00:00Z"});
        if(fn==="snl-chat") return J(503,{error:"not_configured", message:"Questions aren't set up yet."});
        if(fn==="snl-profile") return J(200,{configured:true, statutory:{configured:true, mapped:true}, template:null});
        if(fn==="snl-statutory"){
          if(body.action==="status") return J(200, copy(STATUS_MAPPED));
          if(body.action==="carriers-lines") return J(200,{year:2025, lines:["Homeowners"], cut:false});
          if(body.action==="carriers") return J(200, copy(TC.answer));
        }
        return J(400,{error:"bad",message:"Unknown action."}); }
      if(/supabase\.js/.test(u)) return r.fulfill({contentType:"application/javascript",body:MOCK});
      if(/config\.js/.test(u)) return r.fulfill({contentType:"application/javascript",body:CONFIG});
      if(u.startsWith(BASE)) return r.fulfill({contentType:"text/html",body:fs.readFileSync(WEB+"/index.html","utf8")}); return r.fulfill({status:404,body:""});});
    await p.addInitScript(o=>{ window.__opts=o; }, {role:"reader"});
    await p.goto(BASE+"#filings"); await p.waitForTimeout(400);
    await p.evaluate(()=>{ location.hash="#analytics"; }); await p.waitForTimeout(350);
    t.txt=async sel=>((await p.textContent(sel).catch(()=>""))||"").replace(/\s+/g," ").trim();
    t.noScroll=async()=>p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth);
    t.until=async (cond, ms=6000)=>{ const end=Date.now()+ms; while(Date.now()<end){ if(await cond()) return true; await p.waitForTimeout(40); } return false; };
    t.go=async ()=>{ await t.until(async()=>(await p.$$("[data-tc-line]")).length===2); await p.click("#tcGo"); await t.until(async()=>!!(await p.$("#tcTable"))); await p.waitForTimeout(100); };
    t.dot=async k=>p.$eval(`#tcScatSvg .chpt[data-k="${k}"]`, x=>[+x.dataset.x, +x.dataset.y]);
    t.download=async click=>{ const [d]=await Promise.all([p.waitForEvent("download"), click()]); return {name:d.suggestedFilename(), buf:fs.readFileSync(await d.path())}; };
    return t;
  }

  let t=await open(); let p=t.p;
  await t.go();
  const reqs0=t.reqs.length;
  ok("the line chart is still there, drawn as before", (await p.$$('#tcSvg [data-tcpt="market"]')).length===5 && (await p.textContent("#tcSvgT"))==="Loss ratio, 2021 to 2025: Market");
  ok("a scatter between the line chart and the ranked table", (await t.txt("#tcScatH"))==="Earned premium and loss ratio" && await p.evaluate(()=>{ const a=document.getElementById("tcChart"), s=document.getElementById("tcScat"), r=document.getElementById("tcRanked"); return !!(a.compareDocumentPosition(s)&Node.DOCUMENT_POSITION_FOLLOWING) && !!(s.compareDocumentPosition(r)&Node.DOCUMENT_POSITION_FOLLOWING); }));
  ok("one dot a carrier with both figures", same((await p.$$eval("#tcScatSvg .chpt",e=>e.map(x=>x.dataset.k))).sort(), ["company|92001","company|93001","company|95001","group|9100"]));
  // hand-worked: across log10 6 to 9 over x=90 to 1070; up 40% to 100% over y=412 to 30
  ok("each at its hand-worked place, earned premium on a log scale", near(await t.dot("company|92001"), [841.67, 221.0]) && near(await t.dot("group|9100"), [810.0, 248.85]) && near(await t.dot("company|95001"), [90, 348.33]), [await t.dot("company|92001"), await t.dot("group|9100")]);
  ok("dashed lines at the medians", same(await p.$$eval("#tcScatSvg .chmedln",e=>e.map(x=>x.dataset.med+" "+x.dataset.v)), ["x 100000000","y 67.8125"]) && same(await p.$$eval("#tcScatSvg text.chmedt",e=>e.map(x=>x.textContent)), ["Median: $100M","Median: 67.8%"]));
  ok("the note counts the carriers drawn and those left out, and where the ratio axis starts", (await t.txt("#tcScatNote")).includes("4 carriers drawn") && (await t.txt("#tcScatNote")).includes("Left out: 2 carriers have no earned premium or no loss ratio.") && (await t.txt("#tcScatNote")).endsWith("Loss ratio: the axis starts at 40.0%, not zero."), await t.txt("#tcScatNote"));
  ok("no names until a dot is in hand", (await p.$$("#tcScatSvg text.chlab")).length===0);
  await p.focus('#tcScatSvg .chpt[tabindex="0"]'); await p.waitForTimeout(60);
  ok("from the keyboard: one tab stop, the dot named and the panel shown", (await p.$$('#tcScatSvg .chpt[tabindex="0"]')).length===1 && (await p.$$eval("#tcScatSvg text.chhov",e=>e.map(x=>x.textContent))).join()==="Nonesuch Mutual Co" && (await t.txt("#tcScatTip"))==="Nonesuch Mutual Co Earned premium: $1.0M Loss ratio: 50.0%", await t.txt("#tcScatTip"));
  await p.keyboard.press("ArrowRight"); await p.waitForTimeout(60);
  ok("the arrow keys move across", await p.evaluate(()=>document.activeElement.dataset.k)==="company|93001");
  await p.keyboard.press("Enter"); await p.waitForTimeout(60);
  ok("Enter shows the panel and changes nothing else", (await p.$$("#tcPicks .cchip")).length===0 && await p.isVisible("#tcScatTip"));
  ok("the text table", same(await p.$$eval("#tcScatTbl tbody tr",rs=>rs.map(r=>[...r.cells].map(c=>c.textContent.trim()))), [["Tarrow Mutual Insurance Co","$200M","70.0%"],["Calloway Group","$160M","65.6%"],["Nonesuch Casualty Co","$40M","90.0%"],["Nonesuch Mutual Co","$1.0M","50.0%"]]));
  const png=await t.download(()=>p.click("#tcScatPng"));
  ok("Download chart gives a real PNG, named as Top carriers' exports are", png.name==="snl-top-carriers-chart-scatter-2025-2026-11-13.png" && pngSize(png.buf).sig==="89504e470d0a1a0a" && pngSize(png.buf).w===1272, [png.name, pngSize(png.buf)]);
  ok("no request was made by the chart", t.reqs.length===reqs0, t.reqs.slice(reqs0));
  ok("nothing kept in browser storage", await p.evaluate(()=>!/Tarrow|Calloway|Nonesuch/.test(JSON.stringify({...localStorage})+JSON.stringify({...sessionStorage}))));
  ok("Ask Claude is still told nothing about this view", await p.evaluate(()=>askScreen()===null));
  await p.screenshot({path:path.join(OUTDIR,"charts-analytics-1440.png"), fullPage:true});
  await p.setViewportSize({width:390, height:844}); await p.waitForTimeout(100);
  await p.evaluate(()=>render()); await p.waitForTimeout(100);
  ok("390 wide: drawn narrow, no sideways scroll", (await p.getAttribute("#tcScatSvg","viewBox")).split(" ")[2]==="360" && await t.noScroll(), await p.evaluate(()=>[document.documentElement.scrollWidth, innerWidth]));
  await p.screenshot({path:path.join(OUTDIR,"charts-analytics-390.png"), fullPage:true});
  ok("no page errors", errs.length===0, errs);
  await t.ctx.close();

  await b.close();
  console.log(`${pass} passed, ${fail} failed`); process.exit(fail?1:0);
})().catch(e=>{ console.error(e); process.exit(1); });
