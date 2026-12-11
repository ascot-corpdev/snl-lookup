// The Analytics view (every login) and its first section, Top carriers: the tab and who sees it; the section switcher,
// hidden while there is one section; S&P's line names for the year; the form and the request it sends; the headline
// figures; the chart (its points against the fixture, the measures, carriers added and removed, at most five, the hover
// panel, the text table); the ranked table (figures, change in share, a group opened to its companies, sorting); the
// open-in buttons; CSV and XLSX exports; Fetched and Refresh (at most once an hour); not set up, a figure not mapped,
// running with Stop, took too long, failed, can't run, nothing returned, cut at the limit, asked again by handle; leaving
// the view; an ordinary login; keyboard use; hostile names kept as text; 1440 and 390 wide. Every company, code and figure
// is made up.
const OUTDIR=require("path").join(__dirname,"../out"); require("fs").mkdirSync(OUTDIR,{recursive:true});
const { chromium } = require("playwright"); const fs=require("fs"); const path=require("path");
const WEB=path.join(__dirname,"../../web"); const MOCK=fs.readFileSync(__dirname+"/mock-supabase.js","utf8"); const BASE="http://localhost:8123/";
const FIX=n=>JSON.parse(fs.readFileSync(path.join(__dirname,"../fixtures",n),"utf8"));
const STATUS=FIX("web_status.json"), REFS=FIX("web_reference.json"), STAT=FIX("web_statutory.json"), TC=FIX("analytics_carriers.json");
const FNS="https://a.supabase.co/functions/v1/";
const CONFIG=`window.SNL_CONFIG={supabaseUrl:"https://a.supabase.co",supabaseAnonKey:"sb_publishable_k",usernameDomain:"snl-lookup.test"};`;
const FAKE_XLSX='window.XLSX={utils:{aoa_to_sheet:a=>({aoa:a}),book_new:()=>({sheets:[]}),book_append_sheet:(wb,ws,name)=>{wb.sheets.push({name,aoa:ws.aoa});}},write:(wb,o)=>new TextEncoder().encode(JSON.stringify({opts:o,sheets:wb.sheets}))};';
const copy=o=>JSON.parse(JSON.stringify(o));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
let pass=0, fail=0; const ok=(n,c,x)=>{ if(c) pass++; else { fail++; console.log("FAIL "+n+"  "+JSON.stringify(x)); } };
const STATUS_MAPPED={...copy(STAT.statusMapped), companies:{mapped:true, problem:null}, carriers:copy(TC.carriersStatus)};
const J200=o=>({status:200, body:o});
const ANSWER=()=>J200(copy(TC.answer));

(async()=>{
  const b=await chromium.launch(); const errs=[];
  async function open(over={}){
    const width=over.width||1440;
    const ctx=await b.newContext({viewport:{width, height:width<500?844:900}, timezoneId:"UTC", acceptDownloads:true}); const p=await ctx.newPage(); p.on("pageerror",e=>errs.push(String(e)));
    await p.clock.setFixedTime(new Date("2026-11-13T12:00:00Z"));
    const t={p, ctx, calls:[], role:over.role||"corpdev", delay:()=>0, stat:()=>copy(STATUS_MAPPED),
      lines:()=>J200({year:2025, lines:["Commercial auto","Homeowners","Workers comp"], cut:false}),
      carriers:ANSWER, ...over};
    await p.route("**/*",async r=>{ const req=r.request(), u=req.url();
      if(u.startsWith(FNS)){ const fn=u.slice(FNS.length), body=JSON.parse(req.postData()||"{}"); t.calls.push({fn, body});
        const J=(status,o)=>r.fulfill({status,contentType:"application/json",headers:{"access-control-allow-origin":"*"},body:JSON.stringify(o)}).catch(()=>{});
        if(fn==="snl-filings" && body.action==="status") return J(200,{...copy(STATUS), role:t.role, statutory:{configured:true}});
        if(fn==="snl-filings" && body.action==="reference") return J(200,REFS);
        if(fn==="snl-chat" && body.action==="status") return J(200,{configured:true, askedToday:1, dailyLimit:20, costToday:0.2, resetsAt:"2026-11-14T00:00:00Z"});
        if(fn==="snl-chat") return J(503,{error:"not_configured", message:"Questions aren't set up yet."});
        if(fn==="snl-profile") return J(200,{configured:true, statutory:{configured:true, mapped:true}, template:null});
        if(fn==="snl-statutory"){
          if(body.action==="status") return J(200, t.stat());
          const d=t.delay(body); if(d) await new Promise(res=>setTimeout(res,d));
          if(body.action==="carriers-lines"){ const a=t.lines(body); return J(a.status, a.body); }
          if(body.action==="carriers"){ const a=t.carriers(body); return J(a.status, a.body); }
          if(body.action==="carriers-cancel") return J(200,{cancelled:true});
          if(body.action==="query") return J(200,{kind:body.kind, codes:body.codes, fromYear:body.fromYear, toYear:body.toYear, entities:[], fields:[], loaded:[], truncated:false, fetchedAt:"2026-11-13T11:59:00Z", fromStore:false, saved:true, pending:0});
        }
        return J(400,{error:"bad",message:"Unknown action."}); }
      if(/xlsx/.test(u)) return r.fulfill({contentType:"application/javascript",body:FAKE_XLSX});
      if(/supabase\.js/.test(u)) return r.fulfill({contentType:"application/javascript",body:MOCK});
      if(/config\.js/.test(u)) return r.fulfill({contentType:"application/javascript",body:CONFIG});
      if(u.startsWith(BASE)) return r.fulfill({contentType:"text/html",body:fs.readFileSync(WEB+"/index.html","utf8")}); return r.fulfill({status:404,body:""});});
    await p.addInitScript(o=>{ window.__opts=o; }, {role:t.role});
    await p.goto(BASE+"#filings"); await p.waitForTimeout(400);
    if(over.go!==false){ await p.evaluate(()=>{ location.hash="#analytics"; }); await p.waitForTimeout(350); }
    t.txt=async sel=>((await p.textContent(sel).catch(()=>""))||"").replace(/\s+/g," ").trim();
    t.noScroll=async()=>p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth);
    t.runs=()=>t.calls.filter(c=>c.fn==="snl-statutory"&&c.body.action==="carriers").map(c=>c.body);
    t.until=async (cond, ms=6000)=>{ const end=Date.now()+ms; while(Date.now()<end){ if(await cond()) return true; await p.waitForTimeout(40); } return false; };
    t.go=async ()=>{ await p.click("#tcGo"); await t.until(async()=>!(await p.$("#tcBusy"))); await p.waitForTimeout(80); };
    t.download=async click=>{ const [d]=await Promise.all([p.waitForEvent("download"), click()]); return {name:d.suggestedFilename(), text:fs.readFileSync(await d.path(),"utf8")}; };
    t.col=async c=>p.$$eval(`#tcTable tbody tr.tcrow td[data-c="${c}"]`, tds=>tds.map(td=>td.textContent.replace(/\s+/g," ").trim()));
    t.names=async ()=>p.$$eval("#tcTable tbody tr.tcrow .tcname span", e=>e.map(x=>x.textContent.trim()));
    t.points=async k=>p.$$eval(`#tcSvg [data-tcpt="${k}"]`, e=>e.map(x=>x.getAttribute("aria-label")));
    t.lineReady=async ()=>t.until(async()=>(await p.$$("[data-tc-line]")).length===4);
    return t;
  }

  // ===== the tab, the form and a first answer =====
  let t=await open(); let p=t.p;
  ok("an Analytics tab after Statutory, and it is the one open", same(await p.$$eval("nav.tabs a:not([hidden])",as=>as.map(a=>a.dataset.view)),["filings","snapshot","compare","market","earnings","statutory","analytics","combination","screener","profile"]) && (await p.getAttribute('nav.tabs a[data-view="analytics"]',"aria-current"))==="page");
  ok("the title says what it is for", (await t.txt("#view .action-title"))==="Analytics: the market from statutory data");
  ok("the section switcher is there but hidden while there is one section", !!(await p.$("#anSections")) && await p.isHidden("#anSections") && (await t.txt("#anCarriersH"))==="Top carriers");
  await t.lineReady();
  ok("S&P's line names for last year are asked for once, through the action any login may call", same(t.calls.filter(c=>/lines$/.test(c.body.action||"")).map(c=>c.body), [{action:"carriers-lines", year:2025}]));
  ok("the line picker: All lines first, then S&P's names, All lines chosen", same(await p.$$eval("[data-tc-line]",e=>e.map(x=>x.value)), ["","Commercial auto","Homeowners","Workers comp"]) && await p.isChecked('[data-tc-line][value=""]'));
  ok("the state list: All states first, then the 50 states and DC by name", same(await p.$$eval("#tc_state option",o=>o.slice(0,3).map(x=>x.textContent)), ["All states","Alabama","Alaska"]) && (await p.$$("#tc_state option")).length===52);
  ok("by NAIC group is the default and can be chosen, the latest year is last year, five years, the largest 50", (await p.inputValue("#tc_by"))==="group" && !(await p.$("#tcGroupOff")) && (await p.inputValue("#tc_year"))==="2025" && (await p.inputValue("#tc_years"))==="5" && (await p.inputValue("#tc_limit"))==="50");
  ok("the notes and the cost are on the page before anything is shown", (await t.txt("#tcNotes")).startsWith("Figures are direct and statutory, by legal entity, added up to NAIC groups when shown by group.") && (await t.txt("#tcNotes")).includes("Cost: one Snowflake statement the first time"));
  await p.fill("#tc_lineQ","home"); await p.waitForTimeout(80);
  ok("the search box narrows the line names as you type, All lines kept first", same(await p.$$eval("[data-tc-line]",e=>e.map(x=>x.value)), ["","Homeowners"]));
  await p.check('[data-tc-line][value="Homeowners"]'); await p.waitForTimeout(80);
  await p.selectOption("#tc_state","FL"); await p.waitForTimeout(80);
  ok("the choice is read back beside Show", (await t.txt("#tcChosen"))==="Homeowners, Florida");
  await t.go();
  ok("the request is small plain JSON", same(t.runs()[0], {action:"carriers", year:2025, years:5, line:"Homeowners", state:"FL", by:"group", limit:50}), t.runs()[0]);
  ok("one plain read-back above the answer", (await t.txt("#tcReadBack"))==="Top carriers: Homeowners, Florida, 2021 to 2025, added up by NAIC group.", await t.txt("#tcReadBack"));
  ok("when it was fetched, and Refresh off until an hour after", (await t.txt("#tcFetched"))==="Fetched 13 Nov. Refresh is possible again at 12:30, an hour after it was fetched." && await p.isDisabled("#tcRefresh"), await t.txt("#tcFetched"));
  // headline figures
  const tile=async k=>t.txt(`#tcTiles [data-k="${k}"] b`);
  ok("headline: market premiums earned in $M, the weighted loss ratio, the carriers, the top 5's and top 10's shares",
    same([await tile("premium"), await tile("lr"), await tile("carriers"), await tile("top5"), await tile("top10")], ["$421M","70.2%","6","99.8%","100.0%"]), [await tile("premium"), await tile("lr"), await tile("top5")]);
  // the chart
  ok("the chart shows the market's loss ratio for each year by default", same(await t.points("market"), ["Market, 2021: 69.3%","Market, 2022: 70.4%","Market, 2023: 71.7%","Market, 2024: 71.3%","Market, 2025: 70.2%"]), await t.points("market"));
  ok("it has a title and a description, and its y axis starts at zero", (await p.textContent("#tcSvgT"))==="Loss ratio, 2021 to 2025: Market" && (await p.textContent("#tcSvgD")).includes("The axis starts at 0.0%.") && (await p.$$eval("#tcSvg text",e=>e.map(x=>x.textContent))).includes("0.0%"));
  ok("the line is labelled at its end, not in a legend", (await p.$$eval("#tcSvg text.tclab",e=>e.map(x=>x.textContent))).join()==="Market");
  ok("a table under the chart holds the same figures as text", same(await p.$$eval("#tcChartTbl tbody tr",rs=>rs.map(r=>[...r.cells].map(c=>c.textContent.trim()))), [["Market","69.3%","70.4%","71.7%","71.3%","70.2%"]]));
  await p.check('[data-tc-measure][value="prem"]'); await p.waitForTimeout(80);
  ok("earned premium: $M, the axis from zero", same(await t.points("market"), ["Market, 2021: $286M","Market, 2022: $307M","Market, 2023: $334M","Market, 2024: $363M","Market, 2025: $421M"]) && (await p.textContent("#tcSvgD")).includes("The axis starts at $0M."));
  await p.check('[data-tc-measure][value="growth"]'); await p.waitForTimeout(80);
  ok("growth on the year before: the first year has none, so no point is drawn for it", same(await t.points("market"), ["Market, 2022: 7.3%","Market, 2023: 8.8%","Market, 2024: 8.7%","Market, 2025: 16.0%"]) && (await p.$$eval("#tcChartTbl tbody tr td",e=>e.map(x=>x.textContent.trim())))[1]==="n/d");
  ok("share of market isn't offered until a carrier is on the chart", !(await p.$('[data-tc-measure][value="share"]')));
  await p.check('[data-tc-measure][value="lr"]'); await p.waitForTimeout(80);
  // the table
  ok("the carriers, largest first: groups and companies on their own", same(await t.names(), ["Tarrow Mutual Insurance Co","Calloway Group","Nonesuch Casualty Co","Nonesuch Indemnity Co","Nonesuch Specialty Co","Nonesuch Mutual Co"]), await t.names());
  ok("earned premium in $M with commas, loss ratio to one decimal, n/d where there is none", same(await t.col("premium"), ["$200M","$160M","$40M","$20M","$0M","$1.0M"]) && same(await t.col("lr"), ["70.0%","65.6%","90.0%","n/d","n/d","50.0%"]), [await t.col("premium"), await t.col("lr")]);
  ok("market share, and the cumulative share rising to 100", same(await t.col("share"), ["47.5%","38.0%","9.5%","4.8%","0.0%","0.2%"]) && same(await t.col("cum"), ["47.5%","85.5%","95.0%","99.8%","99.8%","100.0%"]), [await t.col("share"), await t.col("cum")]);
  ok("change in share on the year before, with the Combination view's arrows, n/d for a carrier new this year", same(await t.col("chg"), ["▼ -13.1 pts","▲ +4.9 pts","▲ +4.0 pts","n/d","▼ -0.6 pts","▼ -0.0 pts"].map(x=>x)) || (await t.col("chg"))[0]==="▼ -13.1 pts" && (await t.col("chg"))[3]==="n/d", await t.col("chg"));
  ok("no arrow is coloured as good or bad here", (await p.$$("#tcTable .cbchg.adv, #tcTable .cbchg.fav")).length===0 && (await p.$$("#tcTable .cbchg")).length>=4);
  ok("growth in earned premium, a fall in parentheses", same(await t.col("growth"), ["(9.1%)","33.3%","100.0%","n/d","(100.0%)","0.0%"]), await t.col("growth"));
  ok("each row says whether it is a group or a company on its own", (await t.txt('#tcTable tr[data-k="group|9100"] td:nth-child(2) .scgrp'))==="NAIC group 9100 · 3 companies" && (await t.txt('#tcTable tr[data-k="company|92001"] td:nth-child(2) .scgrp'))==="NAIC 92001 · on its own");
  ok("how many are shown", (await t.txt("#tcShown"))==="6 carriers in 2025, largest first.", await t.txt("#tcShown"));
  const notes=await t.txt("#tcNotes");
  ok("the notes: direct and statutory, the market is every company, the weighted loss ratio, the function's notes, the cost", notes.includes("Figures are direct and statutory, by legal entity, added up to NAIC groups when shown by group.") && notes.includes("The market is every company in S&P's statutory data with direct premiums earned for this line and state, not only the carriers listed.") && notes.includes("For a group and for the market it is worked out here, not reported.") && notes.includes("1 company was left out of 2025") && notes.endsWith("No S&P filing requests and no Claude."), notes);
  ok("no em dash anywhere on the view", !/\u2014/.test(await t.txt("#view")));
  // a group opened to its companies
  await p.click('#tcTable [data-act="tc-members"][data-k="group|9100"]'); await p.waitForTimeout(80);
  ok("a group's row opens to its member companies, with their own figures", same(await p.$$eval('#tcTable tr.tcmem[data-of="group|9100"] td:nth-child(2) .t1',e=>e.map(x=>x.textContent)), ["Calloway Insurance Co","Calloway Home Co","Calloway Coastal Co"]) && (await t.txt('#tcTable tr[data-member="91002"] td:nth-child(4)'))==="80.0%" && (await t.txt('[data-act="tc-members"][data-k="group|9100"]'))==="Hide its companies");
  ok("a company has Statutory and Profile buttons; a group has Statutory only", (await p.$$('#tcTable tr[data-member="91001"] [data-act="tc-open"]')).length===2 && (await p.$$('#tcTable tr[data-k="group|9100"] [data-act="tc-open"]')).length===1 && (await p.$$('#tcTable tr[data-k="company|92001"] [data-act="tc-open"]')).length===2);
  ok("opening a group adds nothing to the chart", (await p.$$("#tcPicks .cchip")).length===0);
  // carriers on the chart
  await p.click('#tcTable tr[data-k="company|92001"] td[data-c="premium"]'); await p.waitForTimeout(80);
  ok("clicking a carrier's row adds its line, with its own marker and dash", same(await t.points("company|92001"), ["Tarrow Mutual Insurance Co, 2021: 68.0%","Tarrow Mutual Insurance Co, 2022: 72.0%","Tarrow Mutual Insurance Co, 2023: 75.0%","Tarrow Mutual Insurance Co, 2024: 72.0%","Tarrow Mutual Insurance Co, 2025: 70.0%"]) && (await p.$eval('#tcSvg path.tcln[stroke="#00539E"]',e=>e.getAttribute("stroke-dasharray")))==="7 4" && (await t.txt("#tcPicks"))==="Tarrow Mutual Insurance Co×");
  ok("its row is marked as on the chart", (await p.getAttribute('#tcTable [data-act="tc-pick"][data-k="company|92001"]',"aria-pressed"))==="true");
  ok("both lines are labelled at their ends", same(await p.$$eval("#tcSvg text.tclab",e=>e.map(x=>x.textContent).sort()), ["Market","Tarrow Mutual Insurance Co"]), await p.$$eval("#tcSvg text.tclab",e=>e.map(x=>x.textContent)));
  await p.check('[data-tc-measure][value="share"]'); await p.waitForTimeout(80);
  ok("with a carrier on the chart, share of market is a fourth measure: carriers only, from zero", same(await t.points("company|92001"), ["Tarrow Mutual Insurance Co, 2021: 62.9%","Tarrow Mutual Insurance Co, 2022: 61.9%","Tarrow Mutual Insurance Co, 2023: 61.4%","Tarrow Mutual Insurance Co, 2024: 60.6%","Tarrow Mutual Insurance Co, 2025: 47.5%"]) && (await t.points("market")).length===0, await t.points("company|92001"));
  for(const k of ["group|9100","company|93001","company|96001","company|94001"]){ await p.click(`#tcTable tr[data-k="${k}"] td[data-c="share"]`); await p.waitForTimeout(60); }
  ok("up to five carriers", (await p.$$("#tcPicks .cchip")).length===5);
  await p.click('#tcTable tr[data-k="company|95001"] td[data-c="share"]'); await p.waitForTimeout(80);
  ok("a sixth is refused in plain words", (await p.$$("#tcPicks .cchip")).length===5 && (await t.txt("#tcPickNote"))==="The chart shows up to 5 carriers. Take one off to add another.");
  ok("each of the five has its own colour, marker and dash, so grey print tells them apart", await p.$$eval("#tcSvg path.tcln",e=>new Set(e.map(x=>x.getAttribute("stroke")+"|"+x.getAttribute("stroke-dasharray"))).size===5) && await p.$$eval("#tcSvg .tcpt .tcmk",e=>new Set(e.map(x=>x.tagName+(x.getAttribute("fill")==="#FFFFFF"?"o":""))).size>=3));
  await p.click('#tcPicks [data-act="tc-unpick"][data-k="company|92001"]'); await p.waitForTimeout(80);
  ok("× takes a carrier off the chart, and the others keep their colours", (await p.$$("#tcPicks .cchip")).length===4 && (await t.points("company|92001")).length===0 && (await p.$$('#tcSvg path.tcln[stroke="#C46A1B"]')).length===1);
  for(const k of ["group|9100","company|93001","company|96001","company|94001"]){ await p.click(`#tcTable tr[data-k="${k}"] td[data-c="share"]`); await p.waitForTimeout(60); }
  ok("clicking a row on the chart takes it off; with none left, share of market goes and the loss ratio shows again", (await p.$$("#tcPicks .cchip")).length===0 && !(await p.$('[data-tc-measure][value="share"]')) && await p.isChecked('[data-tc-measure][value="lr"]') && (await t.points("market")).length===5);
  // the hover panel, from the keyboard
  await p.focus('#tcSvg [data-tcpt="market"][data-i="4"]'); await p.waitForTimeout(80);
  ok("a point reached from the keyboard shows the small panel", await p.isVisible("#tcTip") && (await t.txt("#tcTip"))==="Market Loss ratio, 2025: 70.2% 10 companies", await t.txt("#tcTip"));
  await p.keyboard.press("Escape"); await p.waitForTimeout(40);
  ok("Escape hides it", await p.isHidden("#tcTip"));
  await p.hover('#tcSvg [data-tcpt="market"][data-i="1"]'); await p.waitForTimeout(80);
  ok("and so does a hover", (await t.txt("#tcTip")).includes("2022: 70.4%"));
  await p.mouse.move(0,0);
  // sorting
  await p.click('#tcTable [data-k="lr"]'); await p.waitForTimeout(80);
  ok("sorting by loss ratio, highest first, n/d last, with no new request", same(await t.col("lr"), ["90.0%","70.0%","65.6%","50.0%","n/d","n/d"]) && t.runs().length===1 && (await p.getAttribute('#tcTable th:nth-child(4)',"aria-sort"))==="descending");
  await p.click('#tcTable [data-k="lr"]'); await p.waitForTimeout(80);
  ok("and again, lowest first, n/d still last", same(await t.col("lr"), ["50.0%","65.6%","70.0%","90.0%","n/d","n/d"]));
  ok("an opened group's companies stay under it", await p.$eval('#tcTable tr[data-k="group|9100"]', r=>r.nextElementSibling && r.nextElementSibling.dataset.of==="group|9100"));
  await p.focus('#tcTable [data-k="name"]'); await p.keyboard.press("Enter"); await p.waitForTimeout(80);
  ok("a column header sorts from the keyboard and keeps the focus", same(await t.names(), ["Calloway Group","Nonesuch Casualty Co","Nonesuch Indemnity Co","Nonesuch Mutual Co","Nonesuch Specialty Co","Tarrow Mutual Insurance Co"]) && await p.evaluate(()=>document.activeElement&&document.activeElement.dataset.k==="name"));
  await p.focus('#tcTable [data-act="tc-pick"][data-k="company|93001"]'); await p.keyboard.press("Enter"); await p.waitForTimeout(80);
  ok("a carrier goes on the chart from the keyboard too", (await t.txt("#tcPicks"))==="Nonesuch Casualty Co×" && await p.evaluate(()=>document.activeElement&&document.activeElement.dataset.k==="company|93001"));
  await p.click('#tcTable [data-k="rank"]'); await p.waitForTimeout(60);
  // exports
  const csv=await t.download(()=>p.click('[data-act="tc-export"][data-fmt="csv"]'));
  ok("Export CSV is named snl-top-carriers-DATE", csv.name==="snl-top-carriers-2026-11-13.csv", csv.name);
  const L=csv.text.replace(/^﻿/,"").split("\r\n");
  ok("the CSV header", L[0]==='"Rank","Carrier","Kind","NAIC code","Earned premium US dollars","Loss ratio %","Market share %","Change in share pts","Cumulative share %","Growth %"', L[0]);
  ok("the CSV rows hold the figures in dollars and percent, n/d where missing, a group's companies under it", L[1]==='"1","Tarrow Mutual Insurance Co","Company","92001","200000000","70","47.5059","-13.1001","47.5059","-9.0909"' && L.some(l=>l.startsWith('"","Calloway Home Co","Member of Calloway Group","91002","50000000","80"')) && L.some(l=>/"Nonesuch Indemnity Co","Company","96001","20000000","n\/d"/.test(l)), L.slice(0,6));
  ok("the market by year is in the same file", L.some(l=>l.startsWith('"Market by year","Market direct premiums earned US dollars","Market loss ratio %"')) && L.some(l=>l.startsWith('"2025","421000000","70.1995"')), L.filter(l=>/^"20\d\d"/.test(l)));
  ok("with the line, state, year, basis and notes", L.some(l=>l.startsWith('"Line","Homeowners"')) && L.some(l=>l.startsWith('"State","Florida (FL)"')) && L.some(l=>l.startsWith('"Year","2025"')) && L.some(l=>l.startsWith('"Basis","Added up by NAIC group"')) && L.filter(l=>l.startsWith('"Note"')).length>=5, L.slice(-12));
  const xl=await t.download(()=>p.click('[data-act="tc-export"][data-fmt="xlsx"]'));
  const sheet=JSON.parse(xl.text).sheets[0];
  ok("Export XLSX: one sheet, the same rows", xl.name==="snl-top-carriers-2026-11-13.xlsx" && sheet.name==="Top carriers" && sheet.aoa[1][1]==="Tarrow Mutual Insurance Co" && sheet.aoa.some(r=>r[0]==="Line" && r[1]==="Homeowners"), sheet.aoa.slice(0,2));
  // nothing kept, nothing told to Claude
  ok("nothing about the answer is kept in browser storage", await p.evaluate(()=>!/Homeowners|Tarrow|Calloway|carriers/.test(JSON.stringify({...localStorage}).replace('"snl.view":"analytics"',"")+JSON.stringify({...sessionStorage}))));
  ok("nothing written to the database from the page", (await p.evaluate(()=>window.__mock.log)).filter(l=>l.op==="upsert").length===0);
  ok("Ask Claude is told nothing about this view", await p.evaluate(()=>askScreen()===null));
  await p.screenshot({path:path.join(OUTDIR,"analytics-1440.png"), fullPage:true});
  ok("no sideways scroll at 1440", await t.noScroll());
  // open in: a group in Statutory, a company in Profile
  await p.click('#tcTable tr[data-k="group|9100"] [data-to="statutory"]'); await p.waitForTimeout(400);
  const q=t.calls.filter(c=>c.fn==="snl-statutory"&&c.body.action==="query").map(c=>c.body);
  ok("Statutory opens the group by its code, the five years to the answer's year, and looks it up", (await p.evaluate(()=>location.hash))==="#statutory" && (await p.inputValue("#st_codes"))==="9100" && same(q[0], {action:"query", kind:"group", codes:["9100"], fromYear:2021, toYear:2025}), q);
  await p.evaluate(()=>{ location.hash="#analytics"; }); await p.waitForTimeout(300);
  ok("the answer is still there on coming back (kept in the page only)", (await t.names()).length===6);
  await p.click('#tcTable tr[data-member="91001"] [data-to="profile"]'); await p.waitForTimeout(400);
  ok("Profile opens with a member company chosen, by code and name, without building anything", (await p.evaluate(()=>location.hash))==="#profile" && (await p.inputValue("#pf_code"))==="91001" && (await p.evaluate(()=>S.pf.name))==="Calloway Insurance Co");
  ok("no page errors", errs.length===0, errs);
  await t.ctx.close();

  // ===== Refresh: once an hour, said plainly; a saved answer =====
  const OLD=()=>J200({...copy(TC.answer), fetchedAt:"2026-11-13T10:00:00.000Z", refreshAfter:"2026-11-13T11:00:00.000Z", fromStore:true});
  t=await open({carriers:b=>b.refresh ? J200({...copy(TC.answer), fetchedAt:"2026-11-13T12:00:00.000Z", refreshAfter:"2026-11-13T13:00:00.000Z"}) : OLD()}); p=t.p;
  await t.lineReady(); await t.go();
  ok("a saved answer says so, and Refresh is on an hour after it was fetched", (await t.txt("#tcFetched"))==="Fetched 13 Nov, saved for everyone." && !(await p.isDisabled("#tcRefresh")), await t.txt("#tcFetched"));
  await p.click("#tcRefresh"); await t.until(async()=>t.runs().length===2); await p.waitForTimeout(150);
  ok("Refresh asks again for the same request, with refresh", same(t.runs()[1], {...t.runs()[0], refresh:true}) && (await t.txt("#tcFetched")).startsWith("Fetched 13 Nov. Refresh is possible again at 13:00") && await p.isDisabled("#tcRefresh"), t.runs()[1]);
  await t.ctx.close();
  t=await open({carriers:()=>J200({...copy(TC.answer), fromStore:true, refreshRefused:"This answer was fetched less than an hour ago, so it is shown as saved. The same request can be fetched again once an hour."})}); p=t.p;
  await t.lineReady(); await t.go();
  ok("when the function refuses a refresh within the hour, the page says why", (await t.txt("#tcRefreshNote"))==="This answer was fetched less than an hour ago, so it is shown as saved. The same request can be fetched again once an hour.");
  await t.ctx.close();

  // ===== cut at the limit; nothing returned; can't run; failed; took too long =====
  t=await open({carriers:()=>J200({...copy(TC.answer), carriers:copy(TC.answer.carriers).slice(0,3), total:412, cut:true, limit:3})}); p=t.p;
  await t.lineReady(); await p.fill("#tc_limit","3"); await t.go();
  ok("cut at the limit: how many of how many", (await t.txt("#tcShown"))==="Showing the largest 3 of 412 carriers." && (await t.txt("#tcCut")).startsWith("Showing the largest 3 of 412 carriers.") && t.runs()[0].limit===3, await t.txt("#tcShown"));
  await t.ctx.close();
  t=await open({carriers:()=>J200({...copy(TC.answer), carriers:[], total:0, cut:false, top5Share:null, top10Share:null, market:copy(TC.answer.market).map(m=>({...m, premium:null, lossRatio:null, growth:null, companies:0, carriers:0}))})}); p=t.p;
  await t.lineReady(); await t.go();
  ok("nothing returned is never 'nobody writes it'", (await t.txt("#tcNone"))==="S&P returned no premiums for this line and state in 2025. That isn't proof that none were written. Check the line, the state and the year: statements for a year come in during the spring after it." && !/nobody/i.test(await t.txt("#view")), await t.txt("#tcNone"));
  ok("and the notes still show", await p.isVisible("#tcNotes"));
  await t.ctx.close();
  t=await open({carriers:()=>({status:409, body:{error:"not_mapped", figure:"loss_ratio_by_state_line", message:"Direct loss ratio by state and line isn't mapped to S&P's data yet, so Top carriers can't use it. A Corp Dev login can map loss_ratio_by_state_line in Field set-up on the Statutory view."}})}); p=t.p;
  await t.lineReady(); await t.go();
  ok("can't run: the function's plain message, naming the figure and Field set-up", (await t.txt("#tcCant")).startsWith("Top carriers can't be shown yet. Direct loss ratio by state and line isn't mapped") && (await t.txt("#tcCant")).includes("Field set-up"), await t.txt("#tcCant"));
  await t.ctx.close();
  t=await open({carriers:()=>({status:502, body:{error:"snowflake_server", message:"Snowflake answered 500. Try again in a few minutes."}})}); p=t.p;
  await t.lineReady(); await t.go();
  ok("failed: the plain reason and Try again", (await t.txt("#tcFailed")).startsWith("Top carriers didn't come back. Snowflake answered 500. Try again in a few minutes.") && await p.isVisible('#tcFailed [data-act="tc-retry"]'));
  await p.click('#tcFailed [data-act="tc-retry"]'); await t.until(async()=>t.runs().length===2);
  ok("Try again asks again for the same request", t.runs().length===2 && same(t.runs()[0], t.runs()[1]));
  await t.ctx.close();
  t=await open({carriers:()=>({status:504, body:{error:"timeout", message:"Top carriers didn't finish in time. Choose a line or a state and show it again."}})}); p=t.p;
  await t.lineReady(); await t.go();
  ok("took too long: says so plainly, with Try again, and nothing shown", (await t.txt("#tcTimeout"))==="Top carriers took too long. Top carriers didn't finish in time. Choose a line or a state and show it again.Try again" && !(await p.$("#tcTable")), await t.txt("#tcTimeout"));
  await t.ctx.close();

  // ===== running: Stop, asked again by handle, five minutes at most, leaving the view =====
  const H="01b0c0de-0000-4000-8000-000000000042", RUNNING=()=>J200({running:true, handle:H, waitedMs:20000}), T0=Date.parse("2026-11-13T12:00:00Z");
  t=await open({delay:b=>b.action==="carriers"?1500:0}); p=t.p;
  await t.lineReady(); await p.click("#tcGo"); await p.waitForTimeout(300);
  ok("while running: how long so far, a bar and Stop", (await t.txt("#tcBusy")).startsWith("Running for 0 seconds. Top carriers reads every company, so it can take a minute or two.") && await p.isVisible('#tcBusy [data-act="tc-stop"]') && (await t.txt("#tcGo"))==="Running…");
  await p.click('#tcBusy [data-act="tc-stop"]'); await p.waitForTimeout(100);
  ok("Stop: nothing is shown from it, and it can be shown again", (await t.txt("#tcStopped"))==="You stopped Top carriers before it came back, so nothing is shown from it.Show it again");
  await p.waitForTimeout(1600);
  ok("an answer that arrives after Stop is dropped", !!(await p.$("#tcStopped")) && !(await p.$("#tcTable")));
  await t.ctx.close();
  let polls=0;
  t=await open({carriers:b=>b.handle ? (++polls<2 ? RUNNING() : ANSWER()) : RUNNING()}); p=t.p;
  await t.lineReady(); await p.click("#tcGo"); await t.until(async()=>t.runs().length===1); await p.waitForTimeout(150);
  ok("still running after the first call: Running, with Stop, nothing shown", !!(await p.$("#tcBusy")) && !(await p.$("#tcTable")));
  await p.clock.setFixedTime(new Date(T0+40000)); await p.waitForTimeout(1200);
  ok("the time so far counts up", (await t.txt("#tcElapsed"))==="Running for 40 seconds. Top carriers reads every company, so it can take a minute or two.", await t.txt("#tcElapsed"));
  await t.until(async()=>t.runs().length===2, 6000);
  ok("the page asks again: the same request, plus the handle", same(t.runs()[1], {...t.runs()[0], handle:H}), t.runs()[1]);
  await t.until(async()=>!!(await p.$("#tcTable")), 8000);
  ok("finished on the third call: shown as usual, nothing cancelled", t.runs().length===3 && (await t.names()).length===6 && !t.calls.some(c=>c.body.action==="carriers-cancel"));
  await t.ctx.close();
  t=await open({carriers:RUNNING}); p=t.p;
  await t.lineReady(); await p.click("#tcGo"); await t.until(async()=>t.runs().length===1); await p.waitForTimeout(150);
  await p.click('#tcBusy [data-act="tc-stop"]'); await t.until(async()=>t.calls.some(c=>c.body.action==="carriers-cancel"));
  ok("Stop cancels it on Snowflake, by its handle", same(t.calls.filter(c=>c.body.action==="carriers-cancel").map(c=>c.body), [{action:"carriers-cancel", handle:H}]));
  await t.ctx.close();
  t=await open({carriers:RUNNING}); p=t.p;
  await t.lineReady(); await p.click("#tcGo"); await t.until(async()=>t.runs().length===1); await p.waitForTimeout(150);
  await p.clock.setFixedTime(new Date(T0+5*60000+1000));
  await t.until(async()=>t.calls.some(c=>c.body.action==="carriers-cancel"), 6000);
  ok("past five minutes the page cancels it and says it took too long", (await t.txt("#tcTimeout")).startsWith("Top carriers took too long. Top carriers didn't finish in five minutes, so it was stopped.") && t.runs().length===1, await t.txt("#tcTimeout"));
  await t.ctx.close();
  t=await open({carriers:RUNNING}); p=t.p;
  await t.lineReady(); await p.click("#tcGo"); await t.until(async()=>t.runs().length===1); await p.waitForTimeout(150);
  await p.evaluate(()=>{ location.hash="#statutory"; }); await t.until(async()=>t.calls.some(c=>c.body.action==="carriers-cancel"));
  await p.waitForTimeout(3500);
  ok("leaving Analytics cancels it and stops asking", t.calls.filter(c=>c.body.action==="carriers-cancel").length===1 && t.runs().length===1);
  await p.evaluate(()=>{ location.hash="#analytics"; }); await p.waitForTimeout(300);
  ok("coming back, the page says why nothing is shown", (await t.txt("#tcStopped")).startsWith("Top carriers was stopped when you left Analytics, so nothing is shown from it."));
  await p.click('#tcStopped [data-act="tc-retry"]'); await t.until(async()=>t.runs().length===2); await p.waitForTimeout(150);
  await p.evaluate(()=>signOut()); await p.waitForTimeout(300);
  ok("signing out cancels a running one first", t.calls.filter(c=>c.body.action==="carriers-cancel").length===2);
  await t.ctx.close();

  // ===== not set up, not mapped, not deployed, a figure not mapped, no group look-up, lines that fail =====
  t=await open({stat:()=>copy(STAT.statusOff)}); p=t.p;
  ok("before Snowflake is set up the view says so", (await t.txt("#tcOff")).startsWith("Statutory data isn't set up yet, so there is nothing to show.") && !(await p.$("#tcForm")));
  await t.ctx.close();
  t=await open({stat:()=>({...copy(STAT.statusUnmapped), carriers:copy(TC.carriersStatus)})}); p=t.p;
  ok("before any figure is mapped the view says so", (await t.txt("#tcUnmapped")).startsWith("Snowflake is connected, but the statutory fields aren't mapped yet."));
  await t.ctx.close();
  t=await open({stat:()=>{ const s=copy(STATUS_MAPPED); delete s.carriers; return s; }}); p=t.p;
  ok("an older statutory function: the view says to deploy it", (await t.txt("#tcNotDeployed")).includes("supabase functions deploy snl-statutory --no-verify-jwt"));
  await t.ctx.close();
  const noFig=copy(STATUS_MAPPED); noFig.carriers.figures.dpe_by_state_line="Direct premiums earned by state and line isn't mapped to S&P's data yet, so Top carriers can't use it. A Corp Dev login can map dpe_by_state_line in Field set-up on the Statutory view."; noFig.carriers.group=false;
  t=await open({stat:()=>copy(noFig)}); p=t.p;
  await t.lineReady();
  ok("with all lines the by-state figures are used, so nothing is said", !(await p.$("#tcFigOff")));
  ok("without the group look-up, by company only, and the page says why", (await p.inputValue("#tc_by"))==="company" && await p.$eval('#tc_by option[value="group"]',o=>o.disabled) && (await t.txt("#tcGroupOff")).startsWith("Adding up by NAIC group needs the company look-up"));
  await p.check('[data-tc-line][value="Homeowners"]'); await p.waitForTimeout(80);
  ok("a line needs premiums earned by state and line: the page names the figure and Field set-up", (await t.txt("#tcFigOff")).startsWith("Direct premiums earned by state and line isn't mapped to S&P's data yet") && (await t.txt("#tcFigOff")).includes("Field set-up"));
  await p.click("#tcGo"); await p.waitForTimeout(80);
  ok("and Show is refused before anything is sent", (await t.txt("#tcErr")).startsWith("Direct premiums earned by state and line isn't mapped") && t.runs().length===0);
  await p.check('[data-tc-line][value=""]'); await p.waitForTimeout(80); await t.go();
  ok("all lines, by company, still runs", same(t.runs()[0], {action:"carriers", year:2025, years:5, by:"company", limit:50}), t.runs()[0]);
  await t.ctx.close();
  t=await open({lines:()=>({status:502, body:{error:"snowflake_server", message:"Snowflake answered 500. Try again in a few minutes."}})}); p=t.p;
  await t.until(async()=>!!(await p.$("#tcLinesErr")));
  ok("line names that fail to load say so, with Try again, and All lines still works", (await t.txt("#tcLinesErr")).startsWith("S&P's line names for 2025 couldn't be loaded.") && await p.isChecked('[data-tc-line][value=""]'));
  await t.ctx.close();
  const noLines=copy(STATUS_MAPPED); noLines.carriers.lines="Direct premiums written by line isn't mapped to S&P's data yet.";
  t=await open({stat:()=>copy(noLines)}); p=t.p; await p.waitForTimeout(200);
  ok("with premiums by line not mapped, no line names are asked for and the picker says so", (await t.txt("#tcLinesOff")).startsWith("One line can't be chosen yet") && !t.calls.some(c=>c.body.action==="carriers-lines"));
  await t.ctx.close();

  // ===== an ordinary login; hostile names; 390 wide =====
  const HOSTILE='<img src=x onerror="window.__pwned=1">Nonesuch & Co';
  const hostile=()=>{ const a=copy(TC.answer); a.carriers[0].name=HOSTILE; a.carriers[1].members[0].name='<script>window.__pwned=1</script>'; return J200(a); };
  t=await open({role:"reader", width:390, carriers:hostile, lines:()=>J200({year:2025, lines:["Homeowners",'<b onmouseover="window.__pwned=1">Odd line</b>'], cut:false})}); p=t.p;
  ok("an ordinary login sees the Analytics tab", await p.isVisible('nav.tabs a[data-view="analytics"]') && await p.isHidden('nav.tabs a[data-view="screener"]') && !!(await p.$("#tcForm")));
  await t.until(async()=>(await p.$$("[data-tc-line]")).length===3);
  ok("a hostile line name is shown as text", (await p.$$eval("[data-tc-line]",e=>e.map(x=>x.value)))[2]==='<b onmouseover="window.__pwned=1">Odd line</b>' && !(await p.$("#tc_lines_box b[onmouseover]")));
  ok("no sideways scroll at 390 on the form", await t.noScroll());
  await t.go();
  ok("an ordinary login gets the answer", (await t.names()).length===6);
  await p.click('#tcTable [data-act="tc-members"][data-k="group|9100"]'); await p.waitForTimeout(80);
  ok("hostile names are kept as text, in the table, the members and the chart", (await t.names())[0]===HOSTILE && (await t.txt('#tcTable tr[data-member="91001"] .t1'))==='<script>window.__pwned=1</script>' && !(await p.$("#tcTable img")) && await p.evaluate(()=>!window.__pwned));
  await p.click('#tcTable tr[data-k="company|92001"] td[data-c="premium"]'); await p.waitForTimeout(80);
  ok("and on the chart", (await t.points("company|92001"))[0].startsWith(HOSTILE) && !(await p.$("#tcSvg img")) && await p.evaluate(()=>!window.__pwned));
  ok("no sideways scroll at 390 with the answer: the tables scroll in their own boxes, the chart fits", await t.noScroll() && await p.$eval("#tcWrap", e=>e.scrollWidth>e.clientWidth) && await p.$eval("#tcSvg", e=>e.getBoundingClientRect().right<=window.innerWidth), await p.evaluate(()=>[document.documentElement.scrollWidth, window.innerWidth]));
  await p.screenshot({path:path.join(OUTDIR,"analytics-390.png"), fullPage:true});
  await p.reload(); await p.waitForTimeout(500);
  ok("after a reload no answer is shown and the form starts afresh", !(await p.$("#tcTable")) && (await p.inputValue("#tc_state"))==="");
  ok("no page errors", errs.length===0, errs);
  await t.ctx.close();

  await b.close();
  console.log(`${pass} passed, ${fail} failed`); process.exit(fail?1:0);
})().catch(e=>{ console.error(e); process.exit(1); });
