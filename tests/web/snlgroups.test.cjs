// SNL groups and subgroups (lookup kind "snl") on every view with a group lookup: Statutory, Profile and Combination
// (base and target). The "SNL group" choice shows only when the field mapping has an SNL group key column; otherwise
// a short note says how to set it up (Corp Dev) or to ask Corp Dev (readers). Finding one by name goes to the
// statutory function's snl-find action (the company list first, else Snowflake); the matches say group or subgroup.
// Without a way to find by name, the views say so. The queries carry kind "snl" and the keys in upper case; labels
// read "SNL group <key>"; names stay text. 1440 and 390 wide. Every company, group, key and figure here is made up.
const OUTDIR=require("path").join(__dirname,"../out"); require("fs").mkdirSync(OUTDIR,{recursive:true});
const { chromium } = require("playwright"); const fs=require("fs"); const path=require("path");
const WEB=path.join(__dirname,"../../web"); const MOCK=fs.readFileSync(__dirname+"/mock-supabase.js","utf8"); const BASE="http://localhost:8123/";
const FIX=n=>JSON.parse(fs.readFileSync(path.join(__dirname,"../fixtures",n),"utf8"));
const STATUS=FIX("web_status.json"), REFS=FIX("web_reference.json"), STAT=FIX("web_statutory.json"), ANSWER=FIX("profilepage_answer.json");
const FNS="https://a.supabase.co/functions/v1/";
const CONFIG='window.SNL_CONFIG={supabaseUrl:"https://a.supabase.co",supabaseAnonKey:"sb_publishable_k",usernameDomain:"snl-lookup.test"};';
const JSZIP_URL="https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js";
const FAKE_JSZIP='window.JSZip=function(){}; window.JSZip.version="3.10.1";';
const FAKE_DECK='window.SNLDeck={inspect:async()=>({ok:true, slides:14, widthIn:13.333, heightIn:7.5}), build:async()=>new TextEncoder().encode("PPTX")};';
const FAKE_SLIDES='window.SNLProfile={plan:f=>[{id:"cover",label:"Cover",included:true,reason:""},{id:"filings",label:"Recent filings",included:false,reason:"Filings are searched by company"}], spec:()=>({fileName:"p.pptx", slides:[]})};';
const copy=o=>JSON.parse(JSON.stringify(o));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
let pass=0, fail=0; const ok=(n,c,x)=>{ if(c) pass++; else { fail++; console.log("FAIL "+n+"  "+JSON.stringify(x)); } };

const SNL_ON={mapped:true, find:false, list:true, fields:3}, SNL_SF={mapped:true, find:true, list:false, fields:3}, SNL_NOFIND={mapped:true, find:false, list:false, fields:3}, SNL_OFF={mapped:false, find:false, list:false, fields:0};
const SETUP_CD="To look up SNL groups and sub-groups, map the SNL group key column in the field set-up. If it isn't in your Snowflake data yet, ask S&P to add it, then map it; nothing else changes.";
const SETUP_READER="SNL groups and sub-groups can't be looked up yet. Ask Corp Dev to set this up.";
// what snl-find answers: from the company list (level and members), or from Snowflake (latest year)
const FOUND={
  calloway:{source:"list", matches:[{key:"GP4012345", name:"Calloway Mutual (SNL P&C Group)", level:"group", members:3, latestYear:null}, {key:"GP4012399", name:"Calloway Personal (SNL P&C Subgroup)", level:"subgroup", members:2, latestYear:null}]},
  tarrow:{source:"snowflake", matches:[{key:"GP4020001", name:"Tarrow (SNL P&C Group)", level:"group", members:null, latestYear:2024}]},
  evil:{source:"list", matches:[{key:"GP4066600", name:'<img src=x onerror="window.__pwn=1">Tarrow & "Sub"', level:"subgroup", members:1, latestYear:null}]},
};
const NAMES={"GP4012345":"Calloway Mutual (SNL P&C Group)","GP4012399":"Calloway Personal (SNL P&C Subgroup)","9001":"Calloway Group"};
// the statutory function's answer to one query: surplus for each code asked, the rest not mapped
function answer(body){
  const fields=(body.fields||["dpw_by_line","surplus"]).map(id=>({id, label:id==="surplus"?"Policyholder surplus":id, unit:"usd", by:/_by_line$/.test(id)?"line":/_by_state$/.test(id)?"state":/_by_reinsurer$/.test(id)?"item":"year", mapped:id==="surplus", error:null,
    rows:id==="surplus"?body.codes.flatMap((c,i)=>[body.toYear-1, body.toYear].map(y=>({code:c, year:y, line:null, state:null, value:(6100+i*1000+(y-body.toYear)*100)*1e3}))):[]}));
  return {kind:body.kind, codes:body.codes, fromYear:body.fromYear, toYear:body.toYear, entities:body.codes.map(c=>({code:c, name:NAMES[c]||null})), fields, loaded:[], truncated:false, source:"S&P Global Market Intelligence statutory data", fetchedAt:"2026-11-13T11:59:00Z", fromStore:false, saved:true, pending:0};
}
const SNL_FACTS=()=>({...copy(ANSWER.facts), entity:{kind:"snl", code:"GP4012345", name:"Calloway Mutual (SNL P&C Group)", groupName:null, naicGroupCode:null}, filings:{unavailable:"S&P filings are searched by company, and an SNL group key isn't in the company list, so this SNL group's filings aren't part of the profile."}});

(async()=>{
  const b=await chromium.launch(); const errs=[];
  async function open(o={}){
    const width=o.width||1440;
    const ctx=await b.newContext({viewport:{width, height:width<500?844:900}, timezoneId:"UTC"}); const p=await ctx.newPage(); p.on("pageerror",e=>errs.push(String(e)));
    await p.clock.setFixedTime(new Date("2026-11-13T12:00:00Z"));
    const role=o.role||"corpdev", snl=o.snl===undefined?SNL_ON:o.snl;
    const t={p, ctx, calls:[]};
    await p.route("**/*",async r=>{ const req=r.request(), u=req.url();
      if(u.startsWith(FNS)){ const fn=u.slice(FNS.length), body=JSON.parse(req.postData()||"{}"); t.calls.push({fn, body});
        const J=(status,x)=>r.fulfill({status,contentType:"application/json",headers:{"access-control-allow-origin":"*"},body:JSON.stringify(x)}).catch(()=>{});
        if(fn==="snl-filings" && body.action==="status") return J(200,{...copy(STATUS), role, statutory:{configured:true}});
        if(fn==="snl-filings" && body.action==="reference") return J(200,REFS);
        if(fn==="snl-filings" && body.action==="resolve") return J(200,{query:body.q, matches:[], note:null});
        if(fn==="snl-chat" && body.action==="status") return J(200,{configured:true, askedToday:1, dailyLimit:20, costToday:0.2, resetsAt:"2026-11-14T00:00:00Z"});
        if(fn==="snl-statutory"){
          if(body.action==="status") return J(200,{...copy(STAT.statusMapped), companies:{mapped:false, problem:null}, ...(snl?{snl}:{})});
          if(body.action==="query") return J(200, answer(body));
          if(body.action==="snl-find"){ const l=String(body.q).toLowerCase(), f=FOUND[Object.keys(FOUND).find(k=>l.startsWith(k))]; return J(200,{q:body.q, matches:f?copy(f.matches):[], more:false, source:f?f.source:"list", fetchedAt:"2026-11-13T11:59:00Z", fromStore:false}); }
        }
        if(fn==="snl-profile"){
          if(body.action==="status") return J(200,{statutory:{configured:true, mapped:true, fields:[], ...(snl?{snl}:{})}, claude:{configured:false}, filings:{configured:true}});
          if(body.action==="facts") return J(200,{facts:SNL_FACTS(), text:copy(ANSWER.text)});
        }
        return J(400,{error:"bad",message:"Unknown action."}); }
      if(u===JSZIP_URL) return r.fulfill({contentType:"application/javascript",body:FAKE_JSZIP});
      if(u===BASE+"deck.js") return r.fulfill({contentType:"application/javascript",body:FAKE_DECK});
      if(u===BASE+"profile-slides.js") return r.fulfill({contentType:"application/javascript",body:FAKE_SLIDES});
      if(u===BASE+"template-builtin.pptx") return r.fulfill({contentType:"application/octet-stream",body:fs.readFileSync(WEB+"/template-builtin.pptx")});
      if(/supabase\.js/.test(u)) return r.fulfill({contentType:"application/javascript",body:MOCK});
      if(/config\.js/.test(u)) return r.fulfill({contentType:"application/javascript",body:CONFIG});
      if(u.startsWith(BASE)) return r.fulfill({contentType:"text/html",body:fs.readFileSync(WEB+"/index.html","utf8")}); return r.fulfill({status:404,body:""});});
    await p.addInitScript(x=>{ window.__opts=x; }, {role, seed:o.base?[["snl_settings","combination_base",{doc:o.base}]]:[]});
    await p.goto(BASE+(o.hash||"#statutory")); await p.waitForTimeout(500);
    t.txt=async sel=>((await p.textContent(sel).catch(()=>""))||"").replace(/\s+/g," ").trim();
    t.list=async sel=>p.$$eval(sel,e=>e.map(x=>x.textContent.replace(/\s+/g," ").trim()));
    t.noScroll=async()=>p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth);
    t.of=(fn,a)=>t.calls.filter(c=>c.fn===fn && c.body.action===a).map(c=>c.body);
    t.kinds=async sel=>p.$$eval(sel,e=>e.map(x=>x.dataset.k));
    t.until=async (cond, ms=5000)=>{ const end=Date.now()+ms; while(Date.now()<end){ if(await cond()) return true; await p.waitForTimeout(40); } return false; };
    return t;
  }

  // ===== Statutory, Corp Dev, the mapping has SNL groups and the company list has them =====
  let t=await open(); let p=t.p;
  ok("Statutory offers SNL group beside the two NAIC kinds", same(await t.kinds('#statForm [data-act="stat-kind"]'),["company","group","snl"]) && (await t.txt('#statForm [data-act="stat-kind"][data-k="snl"]'))==="SNL group");
  ok("no set-up note when SNL groups are mapped", !(await p.$("#st_snlSetup")));
  await p.click('[data-act="stat-kind"][data-k="snl"]'); await p.waitForTimeout(120);
  ok("choosing it: pressed, the box asks for SNL group keys, and what the figures are is said", (await p.getAttribute('[data-act="stat-kind"][data-k="snl"]',"aria-pressed"))==="true" && (await t.txt("#statForm label.f span")).startsWith("SNL group keys") && (await p.getAttribute("#st_codes","placeholder"))==="For example GP4012345, GP4012399" && (await p.getAttribute("#st_codes","inputmode"))==="text" && (await t.txt("#st_snlWhat")).startsWith("SNL groups and sub-groups are S&P's own groupings."));
  ok("Find by name says it finds SNL groups and subgroups", (await t.txt('label[for="st_find"]')).includes("SNL group or subgroup's name, or its SNL key"));
  await p.fill("#st_find","Calloway"); await p.click('[data-act="st-find"]'); await p.waitForTimeout(250);
  ok("Find asks the statutory function's snl-find with the name typed, and not the company search", same(t.of("snl-statutory","snl-find"),[{action:"snl-find", q:"Calloway"}]) && t.of("snl-filings","resolve").length===0);
  ok("each match says whether it is a group or a subgroup, its key and its companies", same(await t.list("#st_matches li .t1"),["Calloway Mutual (SNL P&C Group)","Calloway Personal (SNL P&C Subgroup)"]) && same(await t.list("#st_matches li .t2"),["SNL group GP4012345 · 3 companies in the company list","SNL subgroup GP4012399 · 2 companies in the company list"]), await t.list("#st_matches li .t2"));
  await p.click('#st_matches li >> nth=0 >> [data-act="st-add"]'); await p.waitForTimeout(80);
  await p.click('#st_matches li >> nth=1 >> [data-act="st-add"]'); await p.waitForTimeout(80);
  ok("Add puts the keys in the list, named, the first as the subject", (await p.inputValue("#st_codes"))==="GP4012345, GP4012399" && same(await t.list("#st_named .cchip > span"),["Calloway Mutual (SNL P&C Group) SNL group GP4012345 · subject","Calloway Personal (SNL P&C Subgroup) SNL group GP4012399 · peer"]), await t.list("#st_named .cchip > span"));
  ok("added ones say so", same(await t.list("#st_matches li button"),["Added","Added"]));
  await p.screenshot({path:OUTDIR+"/snlgroups-statutory-find.png", fullPage:true});
  await p.click('[data-act="stat-search"]'); await t.until(async()=>!!(await p.$(".statblk table")));
  const q=t.of("snl-statutory","query");
  ok("the query asks by kind snl with the SNL keys", q.length===1 && q[0].kind==="snl" && same(q[0].codes,["GP4012345","GP4012399"]), q);
  ok("the results name each SNL group by its key", same(await t.list('.statblk[data-field="surplus"] tbody td:first-child'),["Calloway Mutual (SNL P&C Group) (SNL group GP4012345) Subject","Calloway Personal (SNL P&C Subgroup) (SNL group GP4012399) Peer"]), await t.list('.statblk[data-field="surplus"] tbody td:first-child'));
  await p.screenshot({path:OUTDIR+"/snlgroups-statutory-results.png", fullPage:true});
  await p.fill("#st_codes","gp4012345"); await p.click('[data-act="stat-search"]'); await t.until(async()=>t.of("snl-statutory","query").length===2);
  ok("a key typed in lower case is sent in upper case", same(t.of("snl-statutory","query")[1].codes,["GP4012345"]));
  await p.fill("#st_codes","GP4012345, 4012399"); await p.click('[data-act="stat-search"]'); await p.waitForTimeout(120);
  ok("a key without its letters is refused on the page, nothing asked", (await t.txt("#statErr"))==="SNL group keys are S&P statutory entity keys: up to 3 letters, then up to 12 digits, like GP4012345. Separate them with commas." && t.of("snl-statutory","query").length===2, await t.txt("#statErr"));
  await p.fill("#st_find","Tarrow"); await p.click('[data-act="st-find"]'); await p.waitForTimeout(250);
  ok("a match found on Snowflake says the latest year of figures", same(await t.list("#st_matches li .t2"),["SNL group GP4020001 · figures to 2024"]));
  await p.fill("#st_find","evil"); await p.click('[data-act="st-find"]'); await p.waitForTimeout(250);
  ok("a name is shown as text, never run", (await t.txt("#st_matches li .t1")).startsWith('<img src=x onerror="window.__pwn=1">Tarrow') && !(await p.evaluate(()=>window.__pwn)));
  await p.fill("#st_find","Nothing like it"); await p.click('[data-act="st-find"]'); await p.waitForTimeout(250);
  ok("no match says so and suggests typing the key", (await t.txt("#st_findNote")).startsWith('No SNL group or subgroup matches "Nothing like it".'));
  await p.fill("#st_find","x"); await p.click('[data-act="st-find"]'); await p.waitForTimeout(100);
  ok("one character is refused before asking", (await t.txt("#st_findErr"))==="Type at least 2 characters of an SNL group's name, or its SNL key." && t.of("snl-statutory","snl-find").length===4);
  ok("Ask Claude is told the SNL query on screen", await p.evaluate(()=>{ const s=askScreen(); return !!s && s.view==="statutory" && s.query.kind==="snl"; }));
  await p.click('[data-act="stat-kind"][data-k="group"]'); await p.waitForTimeout(100);
  ok("back to NAIC group: the company-list finder again, SNL matches cleared", !(await p.$("#st_matches")) && (await t.txt('label[for="st_find"]')).includes("part of a company or group name"));
  await t.ctx.close();

  // ===== Statutory, phone width =====
  t=await open({width:390}); p=t.p;
  await p.click('[data-act="stat-kind"][data-k="snl"]'); await p.waitForTimeout(100);
  await p.fill("#st_find","Calloway"); await p.click('[data-act="st-find"]'); await p.waitForTimeout(250);
  ok("390 wide: the SNL choice and matches fit with no sideways scroll", await t.noScroll() && await p.isVisible("#st_matches"));
  await p.screenshot({path:OUTDIR+"/snlgroups-statutory-390.png", fullPage:true});
  await t.ctx.close();

  // ===== Statutory without SNL groups in the mapping: Corp Dev and a reader =====
  t=await open({snl:SNL_OFF}); p=t.p;
  ok("no SNL column mapped: only the two NAIC kinds, and Corp Dev is told how to set it up, asking S&P if need be", same(await t.kinds('#statForm [data-act="stat-kind"]'),["company","group"]) && (await t.txt("#st_snlSetup"))===SETUP_CD, await t.txt("#st_snlSetup"));
  await p.screenshot({path:OUTDIR+"/snlgroups-statutory-unmapped-corpdev.png"});
  await t.ctx.close();
  t=await open({snl:null}); p=t.p;
  ok("an older function that says nothing of SNL groups: not offered", same(await t.kinds('#statForm [data-act="stat-kind"]'),["company","group"]) && await p.isVisible("#st_snlSetup"));
  await t.ctx.close();
  t=await open({snl:SNL_OFF, role:"reader"}); p=t.p;
  ok("a reader is told to ask Corp Dev", (await t.txt("#st_snlSetup"))===SETUP_READER, await t.txt("#st_snlSetup"));
  await p.screenshot({path:OUTDIR+"/snlgroups-statutory-unmapped-reader.png"});
  await t.ctx.close();

  // ===== Statutory, found by name on Snowflake only; then by key only =====
  t=await open({snl:SNL_SF}); p=t.p;
  await p.click('[data-act="stat-kind"][data-k="snl"]'); await p.waitForTimeout(100);
  ok("with only the mapping's name column, Find by name is offered", await p.isVisible("#st_find"));
  await t.ctx.close();
  t=await open({snl:SNL_NOFIND}); p=t.p;
  await p.click('[data-act="stat-kind"][data-k="snl"]'); await p.waitForTimeout(100);
  ok("by key only: Corp Dev is told to load the company list's SNL columns or map entity.snlName", !(await p.$("#st_find")) && (await t.txt("#st_snlNoFind")).startsWith("To find SNL groups and subgroups by name, load the company list with its SNL group and subgroup columns (README, step 2a), or map the SNL group's name column (entity.snlName)"), await t.txt("#st_snlNoFind"));
  await t.ctx.close();
  t=await open({snl:SNL_NOFIND, role:"reader"}); p=t.p;
  await p.click('[data-act="stat-kind"][data-k="snl"]'); await p.waitForTimeout(100);
  ok("and a reader is told to type the key or ask Corp Dev", (await t.txt("#st_snlNoFind"))==="Finding SNL groups by name isn't set up, so type the SNL group key. Ask Corp Dev to set this up.");
  await p.fill("#st_codes","GP4012345"); await p.click('[data-act="stat-search"]'); await t.until(async()=>t.of("snl-statutory","query").length>0);
  ok("a reader can still look an SNL group up by key", same(t.of("snl-statutory","query").map(x=>[x.kind,x.codes]),[["snl",["GP4012345"]]]));
  await t.ctx.close();

  // ===== Profile =====
  t=await open({hash:"#profile"}); p=t.p;
  ok("Profile offers SNL group beside Company and Group", same(await t.kinds('#pfForm [data-act="pf-kind"]'),["company","group","snl"]));
  await p.click('[data-act="pf-kind"][data-k="snl"]'); await p.waitForTimeout(100);
  ok("choosing it asks for one SNL group key and says the filings aren't part of it", (await t.txt("#pfForm .fgrid label.f span")).startsWith("SNL group key") && (await t.txt("#pf_snlWhat")).includes("Its filings aren't part of the profile"));
  await p.fill("#pf_find","Calloway"); await p.press("#pf_find","Enter"); await p.waitForTimeout(250);
  ok("Find asks snl-find, and the matches say group or subgroup", same(t.of("snl-statutory","snl-find"),[{action:"snl-find", q:"Calloway"}]) && same(await t.list("#pf_matches li .t2"),["SNL group GP4012345 · 3 companies in the company list","SNL subgroup GP4012399 · 2 companies in the company list"]));
  await p.click('#pf_matches li >> nth=0 >> [data-act="pf-choose"]'); await p.waitForTimeout(100);
  ok("choosing fills the key and names it as an SNL group", (await p.inputValue("#pf_code"))==="GP4012345" && (await t.txt("#pf_chosen"))==="Chosen: Calloway Mutual (SNL P&C Group) SNL group GP4012345", await t.txt("#pf_chosen"));
  await p.click("#pf_get"); await t.until(async()=>!!(await p.$("#pfMeta")));
  ok("Get figures asks the profile function by kind snl", same(t.of("snl-profile","facts"),[{action:"facts", kind:"snl", code:"GP4012345"}]));
  ok("the profile names the SNL group and its key", (await t.txt("#pfName"))==="Calloway Mutual (SNL P&C Group)" && (await t.txt("#pfMeta")).includes("SNL group GP4012345"), await t.txt("#pfMeta"));
  await p.screenshot({path:OUTDIR+"/snlgroups-profile.png", fullPage:true});
  await p.fill("#pf_code","4012345"); await p.click("#pf_get"); await p.waitForTimeout(100);
  ok("a key without its letters is refused", (await t.txt("#pfFormErr"))==="SNL group keys are S&P statutory entity keys: up to 3 letters, then up to 12 digits, like GP4012345." && t.of("snl-profile","facts").length===1, await t.txt("#pfFormErr"));
  await t.ctx.close();
  t=await open({hash:"#profile", snl:SNL_OFF, role:"reader"}); p=t.p;
  ok("Profile without SNL groups mapped: not offered, and a reader is told to ask Corp Dev", same(await t.kinds('#pfForm [data-act="pf-kind"]'),["company","group"]) && (await t.txt("#pf_snlSetup"))===SETUP_READER);
  await p.screenshot({path:OUTDIR+"/snlgroups-profile-unmapped-reader.png"});
  await t.ctx.close();
  t=await open({hash:"#profile", snl:SNL_OFF}); p=t.p;
  ok("and Corp Dev is told how to set it up", (await t.txt("#pf_snlSetup"))===SETUP_CD);
  await t.ctx.close();

  // ===== Combination (Corp Dev): an SNL group as the target, then as the base =====
  t=await open({hash:"#combination", base:{kind:"group", codes:["9001"], label:"Calloway Group"}}); p=t.p;
  await t.until(async()=>!!(await p.$("#cb_target_find")));
  ok("the target can be an SNL group", same(await t.kinds('[data-act="cb-kind"][data-w="target"]'),["company","group","snl"]));
  await p.click('[data-act="cb-kind"][data-w="target"][data-k="snl"]'); await p.waitForTimeout(100);
  ok("it asks for one SNL group key", (await p.getAttribute("#cb_target_codes","placeholder"))==="For example GP4012345" && await p.isVisible("#cb_target_snlWhat"));
  await p.fill("#cb_target_find","Calloway"); await p.press("#cb_target_find","Enter"); await p.waitForTimeout(250);
  ok("Find asks snl-find", same(t.of("snl-statutory","snl-find"),[{action:"snl-find", q:"Calloway"}]) && same(await t.list("#cb_target_matches li .t1"),["Calloway Mutual (SNL P&C Group)","Calloway Personal (SNL P&C Subgroup)"]));
  await p.click('#cb_target_matches li >> nth=1 >> [data-act="cb-add"]'); await p.waitForTimeout(100);
  await p.click('#cb_target_matches li >> nth=0 >> [data-act="cb-add"]'); await p.waitForTimeout(100);
  ok("choosing another SNL group replaces the first: one SNL group a side", (await p.inputValue("#cb_target_codes"))==="GP4012345" && same(await t.list("#cb_target_named .cchip > span"),["Calloway Mutual (SNL P&C Group) SNL group GP4012345"]), await t.list("#cb_target_named .cchip > span"));
  await p.click("#cbGo"); await t.until(async()=>t.of("snl-statutory","query").length>=2 && !!(await p.$("#cbWho")));
  const cq=t.of("snl-statutory","query");
  ok("the two sides are looked up on their own: the base by NAIC group, the target by SNL key", same(cq.map(x=>[x.kind, x.codes]).sort(),[["group",["9001"]],["snl",["GP4012345"]]]), cq.map(x=>[x.kind,x.codes]));
  ok("who is combined says the target is an SNL group", (await t.txt("#cbWho")).includes("Target: Calloway Mutual (SNL P&C Group) (SNL group GP4012345)"), await t.txt("#cbWho"));
  await p.screenshot({path:OUTDIR+"/snlgroups-combination.png", fullPage:true});
  await p.click('#cbBase [data-act="cb-edit"]'); await p.waitForTimeout(120);
  ok("the base can be an SNL group too", same(await t.kinds('[data-act="cb-kind"][data-w="base"]'),["company","group","snl"]));
  await p.click('[data-act="cb-kind"][data-w="base"][data-k="snl"]'); await p.waitForTimeout(80);
  await p.fill("#cb_base_codes","gp4012399"); await p.fill("#cb_base_label","Calloway Personal"); await p.click("#cbSave"); await p.waitForTimeout(250);
  ok("the base card names the SNL group key, saved in upper case", (await t.txt("#cbBase")).includes("SNL group key GP4012399"), await t.txt("#cbBase"));
  await t.ctx.close();
  t=await open({hash:"#combination", base:{kind:"snl", codes:["GP4012345"], label:"Calloway Mutual"}}); p=t.p;
  await t.until(async()=>!!(await p.$("#cbBase")));
  ok("a base saved as an SNL group is read back", (await t.txt("#cbBase")).includes("SNL group key GP4012345"), await t.txt("#cbBase"));
  await t.ctx.close();
  t=await open({hash:"#combination", base:{kind:"group", codes:["9001"], label:"Calloway Group"}, snl:SNL_OFF}); p=t.p;
  await t.until(async()=>!!(await p.$("#cb_target_find")));
  ok("without SNL groups mapped: the target can't be one, and Corp Dev is told how", same(await t.kinds('[data-act="cb-kind"][data-w="target"]'),["company","group"]) && (await t.txt("#cb_target_snlSetup"))===SETUP_CD);
  await p.screenshot({path:OUTDIR+"/snlgroups-combination-unmapped.png", fullPage:true});
  await t.ctx.close();

  ok("no page errors", errs.length===0, errs);
  await b.close();
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail?1:0);
})().catch(e=>{ console.error(e); process.exit(1); });
