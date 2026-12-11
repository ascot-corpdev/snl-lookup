// The link between this site and the team's separate deal tracker. 1. A "Deal desk" link after the tabs, from the
// dealDeskUrl setting: Corp Dev only, only for a plain https address (bad ones refused), opening in a new tab with
// rel="noopener noreferrer", the nav whole at 1440 and 390. 2. A company opened from a link there:
// #statutory?find=NAME, #profile?find=NAME and #combination?find=NAME put the name in that view's Find by name box
// (Combination: the target's, never the base's) and run the find without choosing; the address is cleaned at once and
// the back button doesn't bring the name back; nothing in browser storage or the Ask Claude request; no request to
// the tracker; hostile names kept as text; signed out (password and Cloudflare sign-on) then signed in; an ordinary
// login; a second link while open; data not set up; unknown views and parameters. Every name and address is made up.
const OUTDIR=require("path").join(__dirname,"../out"); require("fs").mkdirSync(OUTDIR,{recursive:true});
const { chromium } = require("playwright"); const fs=require("fs"); const path=require("path");
const WEB=path.join(__dirname,"../../web"); const MOCK=fs.readFileSync(__dirname+"/mock-supabase.js","utf8"); const BASE="http://localhost:8123/";
const FIX=n=>JSON.parse(fs.readFileSync(path.join(__dirname,"../fixtures",n),"utf8"));
const STATUS=FIX("web_status.json"), REFS=FIX("web_reference.json"), STAT=FIX("web_statutory.json");
const FNS="https://a.supabase.co/functions/v1/";
const DESK="https://tracker.example.test/deals";
const CONFIG=o=>"window.SNL_CONFIG="+JSON.stringify({supabaseUrl:"https://a.supabase.co", supabaseAnonKey:"sb_publishable_k", usernameDomain:"snl-lookup.test", orgName:"", ...o})+";";
const copy=o=>JSON.parse(JSON.stringify(o));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
let pass=0, fail=0; const ok=(n,c,x)=>{ if(c) pass++; else { fail++; console.log("FAIL "+n+"  "+JSON.stringify(x)); } };
const STATUS_MAPPED={...copy(STAT.statusMapped), companies:{mapped:false, problem:null}};
const PSTATUS=(live=true)=>({statutory:live?{configured:true, mapped:true, fields:[]}:{configured:false, mapped:false, fields:[]}, claude:{configured:true}, filings:{configured:true}});
const BASE_DOC={kind:"group", codes:["9001"], label:"Calloway Group"};
const MATCHES=[{companyId:"4000001", companyName:"Calloway Zed Insurance Co", naicCompanyCode:"90001", institutionId:"5000001", naicGroupCode:"9001", naicGroupName:"Calloway Group"},
               {companyId:"4000002", companyName:"Calloway Zed Home Co", naicCompanyCode:"90002", institutionId:null, naicGroupCode:"9001", naicGroupName:"Calloway Group"}];
const NAME="Calloway Zed", ENC=encodeURIComponent(NAME);

(async()=>{
  const b=await chromium.launch(); const errs=[];
  /* One page per scenario. o: config (extra settings), role, signedOut, base (the saved Combination base), hash (the
     address it opens at), width, cf (Cloudflare sign-on; cfDelay: how long /auth/session takes), stat and pstatus
     (the statutory and profile functions' status answers). */
  async function open(o={}){
    const width=o.width||1440;
    const ctx=await b.newContext({viewport:{width, height:width<500?844:900}, timezoneId:"UTC"}); const p=await ctx.newPage(); p.on("pageerror",e=>errs.push(String(e)));
    await p.clock.setFixedTime(new Date("2026-11-13T12:00:00Z"));
    const t={p, ctx, calls:[], tracker:[], urls:[], role:o.role||"corpdev", sessions:0};
    p.on("request", r=>t.urls.push(r.url()));
    // the tracker, for a new tab the Deal desk link opens (the page itself must never ask it anything)
    await ctx.route(/^https:\/\/tracker\.example\.test\//, r=>r.fulfill({contentType:"text/html", body:"<!doctype html><title>Tracker</title><p>A made-up tracker</p>"}));
    await p.route("**/*",async r=>{ const req=r.request(), u=req.url();
      if(/^https?:\/\/tracker\.example\.test/.test(u)){ t.tracker.push(u); return r.fulfill({status:404,body:""}); }
      const J=(status,x)=>r.fulfill({status,contentType:"application/json",headers:{"access-control-allow-origin":"*","access-control-allow-headers":"*"},body:JSON.stringify(x)}).catch(()=>{});
      if(u===BASE+"auth/session"){ t.sessions++; if(o.cfDelay) await new Promise(res=>setTimeout(res,o.cfDelay));
        return J(200,{accessToken:"tok-1", expiresAt:0, expiresIn:3600, profile:{id:"u1", email:"corpdev1@example.test", username:"corpdev1", displayName:"Corp Dev 1", role:t.role}}); }
      if(u.startsWith(FNS)){ const fn=u.slice(FNS.length), body=JSON.parse(req.postData()||"{}"); t.calls.push({fn, body, raw:req.postData()||""});
        if(fn==="snl-filings" && body.action==="status") return J(200,{...copy(STATUS), role:t.role, statutory:{configured:true}});
        if(fn==="snl-filings" && body.action==="reference") return J(200,REFS);
        if(fn==="snl-filings" && body.action==="resolve") return J(200,{query:body.q, matches:/^calloway/i.test(String(body.q))?copy(MATCHES):[], note:null});
        if(fn==="snl-statutory" && body.action==="status") return o.statFail && !t.statOk ? J(500,{error:"server", message:"Something went wrong on the server."}) : J(200, o.stat?o.stat():copy(STATUS_MAPPED));
        if(fn==="snl-profile" && body.action==="status") return J(200, o.pstatus?o.pstatus():PSTATUS());
        if(fn==="snl-chat" && body.action==="status") return J(200,{configured:true, askedToday:1, dailyLimit:20, costToday:0.2, resetsAt:"2026-11-14T00:00:00Z"});
        if(fn==="snl-chat") return J(503,{error:"not_configured", message:"Questions aren't set up yet."});
        return J(400,{error:"bad",message:"Unknown action."}); }
      if(/supabase\.js/.test(u)) return r.fulfill({contentType:"application/javascript",body:MOCK});
      if(/config\.js/.test(u)) return r.fulfill({contentType:"application/javascript",body:CONFIG({...(o.cf?{signOn:"cloudflare"}:{}), ...(o.config||{})})});
      if(u.startsWith(BASE)) return r.fulfill({contentType:"text/html",body:fs.readFileSync(WEB+"/index.html","utf8")}); return r.fulfill({status:404,body:""});});
    await p.addInitScript(x=>{ window.__opts=x; }, {role:t.role, signedOut:!!o.signedOut, seed:o.base?[["snl_settings","combination_base",{doc:o.base}]]:[]});
    await p.goto(BASE+(o.hash===undefined?"#filings":o.hash)); await p.waitForTimeout(o.wait||450);
    t.txt=async sel=>((await p.textContent(sel).catch(()=>""))||"").replace(/\s+/g," ").trim();
    t.val=async sel=>p.inputValue(sel).catch(()=>null);
    t.has=async sel=>!!(await p.$(sel));
    t.noScroll=async()=>p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth);
    t.resolves=()=>t.calls.filter(c=>c.fn==="snl-filings"&&c.body.action==="resolve").map(c=>c.body.q);
    t.runs=()=>t.calls.filter(c=>(c.fn==="snl-statutory"&&c.body.action!=="status"&&c.body.action!=="codes")||(c.fn==="snl-profile"&&c.body.action!=="status")).map(c=>c.fn+":"+c.body.action);
    t.hash=()=>p.evaluate(()=>location.hash);
    t.stored=()=>p.evaluate(()=>{ const all=s=>{ const o={}; for(let i=0;i<s.length;i++){ const k=s.key(i); o[k]=s.getItem(k); } return o; }; return JSON.stringify([all(localStorage), all(sessionStorage)]); });
    t.go=async h=>{ await p.evaluate(h=>{ location.hash=h; }, h); await p.waitForTimeout(400); };
    t.nav=()=>p.evaluate(()=>[...document.querySelectorAll("nav.tabs a")].filter(a=>!a.hidden).map(a=>{ const r=a.getBoundingClientRect(); return {id:a.id||a.dataset.view, l:r.left, r:r.right, t:r.top, b:r.bottom}; }));
    return t;
  }
  const overlaps=g=>g.some((x,i)=>g.some((y,j)=>i<j && x.l<y.r-0.5 && y.l<x.r-0.5 && x.t<y.b-0.5 && y.t<x.b-0.5));

  // ===== 1. the Deal desk link =====
  let t=await open({config:{dealDeskUrl:DESK}}); let p=t.p;
  ok("Corp Dev, an https address set: a Deal desk link in the nav", await p.isVisible("nav.tabs #dealDesk") && (await t.txt("#dealDesk")).startsWith("Deal desk"));
  const attrs=await p.$eval("#dealDesk",a=>({href:a.getAttribute("href"), target:a.target, rel:a.rel, view:a.dataset.view||null, current:a.getAttribute("aria-current"), cls:a.className, name:a.textContent.replace(/\s+/g," ").trim()}));
  ok("it goes to the setting's address, in a new tab, with rel noopener noreferrer, and is no view of this site", attrs.href===DESK && attrs.target==="_blank" && attrs.rel==="noopener noreferrer" && attrs.view===null && attrs.current===null, attrs);
  ok("its words say it is the team's deal tracker and opens in a new tab", attrs.name==="Deal desk ↗ (your team's deal tracker, opens in a new tab)" && await p.$eval("#dealDesk span[aria-hidden]",s=>s.textContent.trim()==="↗"), attrs);
  ok("it comes after every tab", await p.evaluate(()=>{ const as=[...document.querySelectorAll("nav.tabs a")]; return as[as.length-1].id==="dealDesk"; }));
  const style=await p.evaluate(()=>{ const a=getComputedStyle(document.getElementById("dealDesk")), tab=getComputedStyle(document.querySelector('nav.tabs a[data-view="filings"]')); return {w:a.fontWeight, tw:tab.fontWeight, d:a.textDecorationLine, c:a.color, tc:tab.color}; });
  ok("it looks like a link out, not a tab: plain weight, underlined, another colour", style.w!==style.tw && /underline/.test(style.d) && style.c!==style.tc, style);
  let geo=await t.nav(), desk=geo.find(x=>x.id==="dealDesk"), tabs=geo.filter(x=>x.id!=="dealDesk");
  ok("1440: Home, the nine tabs and the link on one row, the link at the right end, nothing overlapping, no sideways scroll", geo.length===11 && new Set(geo.map(x=>Math.round(x.t))).size===1 && desk.l>=Math.max(...tabs.map(x=>x.r)) && geo.every(x=>x.l>=0 && x.r<=1440) && !overlaps(geo) && await t.noScroll(), geo);
  await p.click('nav.tabs a[data-view="statutory"]'); await p.waitForTimeout(300);
  ok("changing view keeps the link, and it never becomes the open view", await p.isVisible("#dealDesk") && (await p.getAttribute("#dealDesk","aria-current"))===null && (await p.$$('nav.tabs a[aria-current="page"]')).length===1);
  await p.screenshot({path:OUTDIR+"/deallink-nav-1440.png"});
  await p.setViewportSize({width:390,height:844}); await p.waitForTimeout(200);
  geo=await t.nav(); desk=geo.find(x=>x.id==="dealDesk"); tabs=geo.filter(x=>x.id!=="dealDesk");
  ok("390: every tab and the link whole and in sight, none overlapping, the link on a row of its own below the tabs, no sideways scroll", geo.length===11 && geo.every(x=>x.l>=0 && x.r<=390) && !overlaps(geo) && desk.t>=Math.max(...tabs.map(x=>x.b))-0.5 && await t.noScroll(), geo);
  ok("390: Home and the tabs take three rows (Home, the front door's way back, is the tenth item)", new Set(tabs.map(x=>Math.round(x.t))).size===3, tabs.map(x=>x.t));
  await p.screenshot({path:OUTDIR+"/deallink-nav-390.png"});
  // clicking it opens a new tab; this page asks nothing of the tracker (the new tab's request is the browser's own)
  const [popup]=await Promise.all([t.ctx.waitForEvent("page"), p.click("#dealDesk")]); await popup.waitForLoadState().catch(()=>{});
  ok("clicking it opens the tracker in a new tab and leaves this page where it was", popup.url().startsWith(DESK) && (await t.hash())==="#statutory" && await popup.evaluate(()=>window.opener===null && document.referrer===""), popup.url());
  await popup.close();
  ok("the page itself never sent a request to the tracker's address", t.urls.filter(u=>/tracker\.example\.test/.test(u)).length===0 && t.tracker.length===0 && (await p.evaluate(()=>performance.getEntriesByType("resource").filter(e=>/tracker\.example\.test/.test(e.name)).length))===0, t.urls.filter(u=>/tracker/.test(u)));
  ok("nothing else about the tracker on the page: its address only in the link", await p.evaluate(d=>{ const h=document.documentElement.outerHTML; return h.split(d).length===2 && !document.querySelector("iframe,embed,object"); }, DESK));
  await t.ctx.close();

  t=await open({config:{dealDeskUrl:DESK}, role:"reader"}); p=t.p;
  ok("a Reader login never sees the link, though the setting is there", !(await t.has("#dealDesk")) && await p.isVisible("#tabs"));
  await t.ctx.close();
  t=await open({}); p=t.p;
  ok("no setting: no link, and the nav is as before", !(await t.has("#dealDesk")) && (await t.nav()).length===9);
  const bad=["javascript:alert(1)", "JAVASCRIPT:alert(1)", "http://tracker.example.test/", "https://user:pw@tracker.example.test/", "https://user@tracker.example.test/", "https://@tracker.example.test/",
    "https://tracker.example.test/a b", "https://tracker.example.test/\tx", " https://tracker.example.test/a\nb", "https://tracker.example.test/"+"x".repeat(300), "//tracker.example.test/", "https:tracker.example.test", "https:/tracker.example.test",
    "https://", "https:\\\\tracker.example.test", "data:text/html,hi", "ftp://tracker.example.test/", "tracker.example.test", "", "   ", null, 42, {}];
  const refused=await p.evaluate(bad=>bad.map(x=>[x, dlCleanUrl(x)]), bad);
  ok("bad addresses are refused: javascript:, plain http, credentials, spaces and control characters, over 300 characters, no https://, other schemes, blanks", refused.every(([,v])=>v===""), refused.filter(([,v])=>v!==""));
  const fine=await p.evaluate(()=>[dlCleanUrl(" https://tracker.example.test/deals "), dlCleanUrl("https://tracker.example.test"), dlCleanUrl("https://tracker.example.test/deals?view=open#top"), dlCleanUrl("https://tracker.example.test/"+"x".repeat(270))]);
  ok("good addresses are kept: trimmed, with a path, a query or a fragment, up to 300 characters", same(fine.slice(0,3),["https://tracker.example.test/deals","https://tracker.example.test/","https://tracker.example.test/deals?view=open#top"]) && fine[3].length===299, fine);
  await t.ctx.close();
  for(const [label, url] of [["javascript:", "javascript:alert(1)"], ["credentials", "https://user:pw@tracker.example.test/"], ["a space", "https://tracker.example.test/a b"], ["plain http", "http://tracker.example.test/"]]){
    t=await open({config:{dealDeskUrl:url}}); p=t.p;
    ok(`a setting with ${label}: no link at all for Corp Dev`, !(await t.has("#dealDesk")) && (await t.nav()).length===9);
    await t.ctx.close();
  }
  t=await open({config:{dealDeskUrl:'https://tracker.example.test/"><img src=x onerror="window.__pwn=1">'}}); p=t.p;
  ok("an address with markup in it is never markup", !(await p.evaluate(()=>window.__pwn)) && !(await t.has("nav img")), await p.evaluate(()=>document.getElementById("dealDesk")?.outerHTML));
  await t.ctx.close();

  // ===== 2. a company opened from a link =====
  // ----- Statutory, as the page opens -----
  t=await open({hash:"#statutory?find="+ENC, config:{dealDeskUrl:DESK}}); p=t.p;
  ok("#statutory?find=: the Statutory view, the name in its Find by name box", (await t.txt(".action-title"))==="Statutory financials by NAIC company or group" && (await t.val("#st_find"))===NAME);
  ok("the find ran once, as the Find button would, with the name alone", same(t.resolves(),[NAME]) && same(t.calls.find(c=>c.body.action==="resolve").body,{action:"resolve", q:NAME}));
  ok("the matches show, and none is chosen: no code added, nothing looked up", same(await p.$$eval("#st_matches .t1",e=>e.map(x=>x.textContent)),["Calloway Zed Insurance Co","Calloway Zed Home Co"]) && (await t.val("#st_codes"))==="" && (await p.$$("#st_named .cchip")).length===0 && t.runs().length===0, t.runs());
  ok("the address is the bare view at once, and the link made no second history entry", (await t.hash())==="#statutory" && !p.url().includes("find") && (await p.evaluate(()=>history.length))===2, p.url());   // the blank tab, then the page
  ok("nothing in either browser storage holds the name", !(await t.stored()).includes("Zed"), await t.stored());
  ok("Ask Claude is told nothing about it: nothing on screen yet", await p.evaluate(()=>askScreen()===null));
  await p.click("#askFab"); await p.waitForTimeout(150);
  await p.fill("#ask_input","Which states does this company write in?"); await p.click('button[data-act="ask-send"]'); await p.waitForTimeout(300);
  const asked=t.calls.find(c=>c.fn==="snl-chat"&&c.body.action==="ask");
  ok("the Ask Claude request carries the question only, not the name", asked && !asked.raw.includes("Zed") && !("screen" in asked.body), asked&&asked.raw);
  await p.click('#askPanel [data-act="ask-close"]').catch(()=>{}); await p.keyboard.press("Escape"); await p.waitForTimeout(150);
  await p.screenshot({path:OUTDIR+"/deallink-statutory-1440.png"});
  // the reader then chooses: that is what puts a company on screen, as it always did
  await p.click('#st_matches button[data-code="90001"]'); await p.waitForTimeout(150);
  ok("the reader chooses a match: its code goes in the list, as with a typed name", (await t.val("#st_codes"))==="90001");
  // ----- a second link while the page is open: another view, then the same view again -----
  await t.go("profile?find="+encodeURIComponent("Calloway Other Co"));
  ok("a second link while open: the Profile view, its company finder holding the new name, the find run", (await t.txt(".action-title"))==="Company profile as a PowerPoint file" && (await t.val("#pf_find"))==="Calloway Other Co" && t.resolves().at(-1)==="Calloway Other Co" && (await p.$$("#pf_matches li")).length===2);
  ok("nothing chosen on Profile: no code, no figures asked for", (await t.val("#pf_code"))==="" && t.runs().length===0, t.runs());
  ok("the address is cleaned again", (await t.hash())==="#profile");
  await p.goBack(); await p.waitForTimeout(400);
  ok("back: the Statutory view, with no name in the address and no new find", (await t.hash())==="#statutory" && !p.url().includes("find") && t.resolves().length===2);
  await p.goForward(); await p.waitForTimeout(400);
  ok("forward: the bare Profile view, no name in the address, no new find", (await t.hash())==="#profile" && !p.url().includes("find") && t.resolves().length===2);
  ok("no history entry anywhere holds a name", !(await p.evaluate(()=>location.href)).includes("Calloway"));
  await t.go("statutory?find="+encodeURIComponent("Calloway Third"));
  ok("a link to the view already open: the box replaced and the find run again", (await t.val("#st_find"))==="Calloway Third" && t.resolves().at(-1)==="Calloway Third" && (await t.val("#st_codes"))==="90001");
  ok("still nothing in storage, nothing sent to the tracker", !/Zed|Other|Third/.test(await t.stored()) && t.tracker.length===0);
  await t.ctx.close();

  // ----- Profile as the page opens, statutory data live (the full profile's finder) -----
  t=await open({hash:"#profile?find="+ENC}); p=t.p;
  ok("#profile?find=: the full profile's company finder filled and searched, nothing chosen", (await t.val("#pf_find"))===NAME && same(t.resolves(),[NAME]) && (await p.$$("#pf_matches li")).length===2 && (await t.val("#pf_code"))==="" && t.runs().length===0);
  ok("Ask Claude is told nothing of it on Profile either", await p.evaluate(()=>askScreen()===null) && (await t.hash())==="#profile");
  await t.ctx.close();
  // Profile with statutory data not set up: the view shows the filings profile, whose finder gets the name
  t=await open({hash:"#profile?find="+ENC, pstatus:()=>PSTATUS(false), stat:()=>copy(STAT.statusOff)}); p=t.p;
  ok("Profile, statutory not set up: the filings profile's finder filled and searched, the usual note there", (await t.val("#fp_find"))===NAME && same(t.resolves(),[NAME]) && await p.evaluate(()=>S.pf.find.q)===NAME && t.runs().length===0);
  await t.ctx.close();

  // ----- Combination: the target, never the base -----
  t=await open({hash:"#combination?find="+ENC, base:BASE_DOC}); p=t.p;
  ok("#combination?find=: the target's Find by name box filled and searched", (await t.val("#cb_target_find"))===NAME && same(t.resolves(),[NAME]) && (await p.$$("#cb_target_matches li")).length===2);
  ok("the base is left alone: still the saved base, not being changed, its finder not on the page", (await t.txt("#cbBaseLabel"))==="Calloway Group" && !(await t.has("#cb_base_find")) && await p.evaluate(b=>S.cb.edit===null && JSON.stringify(S.cb.base.doc)===JSON.stringify(b), BASE_DOC), await p.evaluate(()=>S.cb.base.doc));
  ok("nothing chosen, no pro forma started", (await t.val("#cb_target_codes"))==="" && t.runs().length===0 && !(await t.has("#cbScale")), t.runs());
  ok("the address is the bare view; nothing stored; Ask Claude told nothing", (await t.hash())==="#combination" && !(await t.stored()).includes("Zed") && await p.evaluate(()=>askScreen()===null));
  await p.screenshot({path:OUTDIR+"/deallink-combination-1440.png"});
  await p.setViewportSize({width:390,height:844}); await p.waitForTimeout(200);
  ok("390: the filled target finder and its matches fit, no sideways scroll", await t.noScroll());
  await p.screenshot({path:OUTDIR+"/deallink-combination-390.png", fullPage:true});
  await t.ctx.close();
  // the base not set yet: the name waits in the target's box, and nothing is looked up until the box is there
  t=await open({hash:"#combination?find="+ENC}); p=t.p;
  ok("Combination with no base: the usual 'set the base' note, the name kept for the target, no find yet", await p.isVisible("#cbBaseNone") && await p.evaluate(()=>S.cb.target.find.q)==="Calloway Zed" && t.resolves().length===0);
  await t.ctx.close();

  // ----- data not set up: the name is placed, the view's usual message shows -----
  t=await open({hash:"#statutory?find="+ENC, stat:()=>copy(STAT.statusOff)}); p=t.p;
  ok("Statutory not set up: the usual message, the name held for its box, no find run", await p.isVisible("#statOff") && await p.evaluate(()=>statFind().q)===NAME && t.resolves().length===0 && (await t.hash())==="#statutory");
  await t.ctx.close();
  t=await open({hash:"#statutory?find="+ENC, statFail:true}); p=t.p;
  ok("Statutory's check failed: the usual problem and its retry, the name held, no find run", await p.isVisible('button[data-act="stat-status-retry"]') && await p.evaluate(()=>statFind().q)===NAME && t.resolves().length===0);
  t.statOk=true; await p.click('button[data-act="stat-status-retry"]'); await p.waitForTimeout(400);
  ok("once the check works on a retry, the box shows the name and the find runs", (await t.val("#st_find"))===NAME && same(t.resolves(),[NAME]) && (await t.val("#st_codes"))==="");
  await t.ctx.close();

  // ----- an ordinary login -----
  t=await open({hash:"#combination?find="+ENC, role:"reader", base:BASE_DOC}); p=t.p;
  ok("a Reader following a #combination link gets what a Reader gets today: the Corp Dev note, no tab, nothing looked up or kept", (await t.txt("#cbOnly"))==="This view is for Corp Dev logins." && t.resolves().length===0 && await p.evaluate(()=>S.cb.target.find.q==="") && (await t.hash())==="#combination");
  await t.go("statutory?find="+ENC);
  ok("a Reader following a #statutory link: the box filled and the find run, as for anyone who can use the view", (await t.val("#st_find"))===NAME && same(t.resolves(),[NAME]));
  await t.ctx.close();

  // ----- hostile and odd names -----
  t=await open({}); p=t.p;
  const cases=[
    ["markup", encodeURIComponent('Calloway <img src=x onerror="window.__pwn=1"> & "Co"'), 'Calloway <img src=x onerror="window.__pwn=1"> & "Co"'],
    ["very long (500 characters)", encodeURIComponent("Calloway "+"y".repeat(491)), ("Calloway "+"y".repeat(491)).slice(0,120)],
    ["spaces, tabs and line breaks", "%20%20Calloway%09Tab%0A%0DCo%20%20", "Calloway Tab Co"],
    ["control and separator characters", "Calloway%00%1F%E2%80%A8Co", "Calloway Co"],
    ["characters beyond ASCII", encodeURIComponent("Calloway Société 🏠"), "Calloway Société 🏠"],
    ["a bad percent sequence", "Calloway%E0%A4%A", "Calloway%E0%A4%A"],
    ["a lone percent sign", "Calloway%", "Calloway%"],
    ["a plus sign and an ampersand", "Calloway+Co%20%26%20Zed", "Calloway+Co & Zed"],
    ["the address's own markers", encodeURIComponent("Calloway #?find=x&y"), "Calloway #?find=x&y"],
  ];
  for(const [label, raw, want] of cases){
    await t.go("statutory?find="+raw);
    const v=await t.val("#st_find");
    ok(`a name with ${label} is kept as text, cleaned like a typed one, and routing still works`, v===want && t.resolves().at(-1)===want && (await t.hash())==="#statutory" && (await t.txt(".action-title"))==="Statutory financials by NAIC company or group", {v, want, last:t.resolves().at(-1)});
  }
  ok("no name ever ran as markup", !(await p.evaluate(()=>window.__pwn)) && !(await t.has("#st_finder img")));
  ok("the box holds at most 120 characters from a link", (await p.evaluate(()=>dlCleanName("x".repeat(500)).length))===120);
  const n0=t.resolves().length;
  for(const raw of ["", "%20%20%20", "%00", "&x=1"]){ await t.go("statutory?find="+raw); }
  ok("a name that is empty once cleaned is ignored: no find, the address cleaned", t.resolves().length===n0 && (await t.hash())==="#statutory", t.resolves().slice(n0));
  await t.go("statutory?x=1&find="+encodeURIComponent("Calloway Params")+"&y=2");
  ok("other parameters are ignored, before or after find", t.resolves().at(-1)==="Calloway Params" && (await t.hash())==="#statutory");
  const n1=t.resolves().length;
  await t.go("statutory?x=1");
  ok("a link with no find goes to the view and fills nothing", t.resolves().length===n1 && (await t.hash())==="#statutory");
  await t.go("filings?find="+ENC);
  ok("find on a view it isn't for: that view, nothing filled, the address cleaned", (await t.txt(".action-title"))==="Search rate, rule and form filings" && t.resolves().length===n1 && (await t.hash())==="#filings" && !(await t.stored()).includes("Zed"));
  await t.go("nowhere?find="+ENC);
  ok("an unknown view behaves as an unknown address does today: the view used last, nothing looked up", (await t.txt(".action-title"))==="Search rate, rule and form filings" && t.resolves().length===n1);
  await t.go("statutory"); await t.go("nowhere");
  ok("an unknown address with no parameters: the view used last, as before", (await t.txt(".action-title"))==="Statutory financials by NAIC company or group");
  await t.go("Statutory?find="+ENC);
  ok("view names are matched exactly, as before: a capitalised one is unknown", t.resolves().length===n1);
  ok("no page errors from any of them", !errs.length, errs);
  await t.ctx.close();

  // ----- signed out, then signed in (username and password) -----
  t=await open({hash:"#profile?find="+ENC, signedOut:true}); p=t.p;
  ok("signed out: the sign-in form, the address already cleaned, the name nowhere but memory", await p.isVisible("#loginForm") && (await t.hash())==="#profile" && !p.url().includes("Zed") && !(await t.stored()).includes("Zed") && t.resolves().length===0);
  await p.fill("#li_user","corpdev1"); await p.fill("#li_pw","correct horse battery"); await p.press("#li_pw","Enter"); await p.waitForTimeout(500);
  ok("signed in: the Profile view with the name in its finder and the find run", (await t.txt(".action-title"))==="Company profile as a PowerPoint file" && (await t.val("#pf_find"))===NAME && same(t.resolves(),[NAME]) && t.runs().length===0);
  await t.ctx.close();
  // a link arriving while the sign-in form is up
  t=await open({signedOut:true}); p=t.p;
  await t.go("combination?find="+ENC);
  ok("a link while signed out: the address cleaned, nothing looked up", (await t.hash())==="#combination" && t.resolves().length===0 && await p.isVisible("#loginForm"));
  await p.fill("#li_user","corpdev1"); await p.fill("#li_pw","correct horse battery"); await p.press("#li_pw","Enter"); await p.waitForTimeout(500);
  ok("after signing in, Corp Dev: Combination's target box holds the name", await p.evaluate(()=>S.cb.target.find.q)===NAME && (await t.txt(".action-title")).startsWith("Combination"));
  await t.ctx.close();

  // ----- Cloudflare sign-on: still signing in when the link arrives -----
  t=await open({hash:"#statutory?find="+ENC, cf:true, cfDelay:700, wait:150}); p=t.p;
  ok("Cloudflare sign-on, still signing in: the address is already the bare view", (await t.hash())==="#statutory" && !p.url().includes("Zed") && await p.isVisible(".login") && t.resolves().length===0);
  await p.waitForTimeout(1100);
  ok("once Cloudflare's sign-in is known: the Statutory view, the box filled and the find run", t.sessions===1 && (await t.val("#st_find"))===NAME && same(t.resolves(),[NAME]) && !(await t.stored()).includes("Zed"));
  await t.ctx.close();

  ok("no page errors", !errs.length, errs);
  await b.close();
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail?1:0);
})().catch(e=>{ console.error(e); process.exit(1); });
