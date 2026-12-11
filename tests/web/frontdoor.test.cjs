// The front door: after sign-in, a Corp Dev login with the deal tracker's address set (dealDeskUrl, a plain https
// address) sees two choices on the bare address or #home: Deal desk (the tracker, in a new tab) and SNL lookup (the view
// used last, else Filings). Readers, Corp Dev without an address or with a bad one, and every address that names a view
// go straight in as before. Home first in the nav and the site title lead back to it, for those who see it only. Tabs,
// status line and Ask Claude are hidden on it; keyboard use; both sign-in routes; sign out and in as someone else; no
// browser storage, no request to the tracker, nothing to Ask Claude; 1440 and 390 wide; a hostile organisation name.
// Every name and address is made up.
const OUTDIR=require("path").join(__dirname,"../out"); require("fs").mkdirSync(OUTDIR,{recursive:true});
const { chromium } = require("playwright"); const fs=require("fs"); const path=require("path");
const WEB=path.join(__dirname,"../../web"); const MOCK=fs.readFileSync(__dirname+"/mock-supabase.js","utf8"); const BASE="http://localhost:8123/";
const FIX=n=>JSON.parse(fs.readFileSync(path.join(__dirname,"../fixtures",n),"utf8"));
const STATUS=FIX("web_status.json"), REFS=FIX("web_reference.json"), STAT=FIX("web_statutory.json");
const FNS="https://a.supabase.co/functions/v1/";
const DESK="https://tracker.example.test/deals";
const CONFIG=o=>"window.SNL_CONFIG="+JSON.stringify({supabaseUrl:"https://a.supabase.co", supabaseAnonKey:"sb_publishable_k", usernameDomain:"snl-lookup.test", orgName:"", ...o})+";";
const copy=o=>JSON.parse(JSON.stringify(o));
let pass=0, fail=0; const ok=(n,c,x)=>{ if(c) pass++; else { fail++; console.log("FAIL "+n+"  "+JSON.stringify(x)); } };
const STATUS_MAPPED={...copy(STAT.statusMapped), companies:{mapped:false, problem:null}};
const PSTATUS={statutory:{configured:true, mapped:true, fields:[]}, claude:{configured:true}, filings:{configured:true}};
const USERS={reader2:{id:"u2", display_name:"Reader 2", role:"reader"}};
const ENC=encodeURIComponent("Calloway Zed");

(async()=>{
  const b=await chromium.launch(); const errs=[];
  /* One page per scenario. o: config (extra settings), role, signedOut, hash (the address it opens at; default the bare
     address), width, cf (Cloudflare sign-on), saved (a view the page remembers, put in localStorage before it loads). */
  async function open(o={}){
    const width=o.width||1440;
    const ctx=await b.newContext({viewport:{width, height:width<500?844:900}, timezoneId:"UTC"}); const p=await ctx.newPage(); p.on("pageerror",e=>errs.push(String(e)));
    await p.clock.setFixedTime(new Date("2026-11-13T12:00:00Z"));
    const t={p, ctx, calls:[], tracker:[], urls:[], role:o.role||"corpdev", sessions:0};
    p.on("request", r=>t.urls.push(r.url()));
    await ctx.route(/^https:\/\/tracker\.example\.test\//, r=>r.fulfill({contentType:"text/html", body:"<!doctype html><title>Tracker</title><p>A made-up tracker</p>"}));
    await p.route("**/*",async r=>{ const req=r.request(), u=req.url();
      if(/^https?:\/\/tracker\.example\.test/.test(u)){ t.tracker.push(u); return r.fulfill({status:404,body:""}); }
      const J=(status,x)=>r.fulfill({status,contentType:"application/json",headers:{"access-control-allow-origin":"*","access-control-allow-headers":"*"},body:JSON.stringify(x)}).catch(()=>{});
      if(u===BASE+"auth/session"){ t.sessions++;
        return J(200,{accessToken:"tok-1", expiresAt:0, expiresIn:3600, profile:{id:"u1", email:"corpdev1@example.test", username:"corpdev1", displayName:"Corp Dev 1", role:t.role}}); }
      if(u.startsWith(FNS)){ const fn=u.slice(FNS.length), body=JSON.parse(req.postData()||"{}"); t.calls.push({fn, body, raw:req.postData()||""});
        if(fn==="snl-filings" && body.action==="status") return J(200,{...copy(STATUS), role:/t-u2$/.test(req.headers().authorization||"")?"reader":t.role, statutory:{configured:true}});   // reader2's token
        if(fn==="snl-filings" && body.action==="reference") return J(200,REFS);
        if(fn==="snl-filings" && body.action==="resolve") return J(200,{query:body.q, matches:[], note:null});
        if(fn==="snl-statutory" && body.action==="status") return J(200, copy(STATUS_MAPPED));
        if(fn==="snl-profile" && body.action==="status") return J(200, copy(PSTATUS));
        if(fn==="snl-chat" && body.action==="status") return J(200,{configured:true, askedToday:1, dailyLimit:20, costToday:0.2, resetsAt:"2026-11-14T00:00:00Z"});
        if(fn==="snl-chat") return J(503,{error:"not_configured", message:"Questions aren't set up yet."});
        return J(400,{error:"bad",message:"Unknown action."}); }
      if(/supabase\.js/.test(u)) return r.fulfill({contentType:"application/javascript",body:MOCK});
      if(/config\.js/.test(u)) return r.fulfill({contentType:"application/javascript",body:CONFIG({...(o.cf?{signOn:"cloudflare"}:{}), ...(o.config||{})})});
      if(u.startsWith(BASE)) return r.fulfill({contentType:"text/html",body:fs.readFileSync(WEB+"/index.html","utf8")}); return r.fulfill({status:404,body:""});});
    await p.addInitScript(x=>{ window.__opts=x; }, {role:t.role, signedOut:!!o.signedOut, users:USERS});
    if(o.saved) await p.addInitScript(v=>{ try{ if(!localStorage.getItem("snl.view")) localStorage.setItem("snl.view", v); }catch{} }, o.saved);
    await p.goto(BASE+(o.hash||"")); await p.waitForTimeout(o.wait||450);
    t.txt=async sel=>((await p.textContent(sel).catch(()=>""))||"").replace(/\s+/g," ").trim();
    t.has=async sel=>!!(await p.$(sel));
    t.door=async()=>!!(await p.$("#frontDoor")) && await p.isVisible("#frontDoor");
    t.noScroll=async()=>p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth);
    t.hash=()=>p.evaluate(()=>location.hash);
    t.stored=()=>p.evaluate(()=>{ const all=s=>{ const o={}; for(let i=0;i<s.length;i++){ const k=s.key(i); o[k]=s.getItem(k); } return o; }; return [all(localStorage), all(sessionStorage)]; });
    t.go=async h=>{ await p.evaluate(h=>{ location.hash=h; }, h); await p.waitForTimeout(400); };
    t.chrome=()=>p.evaluate(()=>({tabs:!document.getElementById("tabs").hidden, strip:!document.getElementById("strip").hidden, ask:!document.getElementById("askRoot").hidden && !!document.getElementById("askFab"),
      who:!document.getElementById("whoDot").hidden, out:!document.getElementById("signoutBtn").hidden || !!document.querySelector('#whoMenu [data-act="signout"]')}));
    t.home=()=>p.evaluate(()=>{ const a=document.getElementById("fdHome"), first=document.querySelector("nav.tabs a"); return {home:!!a, first:!!a && first===a, current:a?a.getAttribute("aria-current"):null, title:!!document.querySelector("header.top h1 a#fdTitle"), titleHref:document.querySelector("header.top h1 a")?.getAttribute("href")||null, titleText:document.querySelector("header.top h1").textContent}; });
    t.title=async()=>(await t.txt(".action-title"));
    return t;
  }
  const FILINGS="Search rate, rule and form filings", STATUTORY="Statutory financials by NAIC company or group";
  const TITLE="SNL lookup: insurance filings and statutory data";

  // ===== 1. Corp Dev with an address, on the bare address =====
  let t=await open({config:{dealDeskUrl:DESK}}); let p=t.p;
  ok("Corp Dev with an address, bare address: the front door shows", await t.door() && (await t.hash())==="");
  ok("one clear heading, neutral wording with no organisation name set", (await p.$$eval("#frontDoor h2",e=>e.map(x=>x.textContent)))[0]==="Where would you like to go?" && (await p.$$("#frontDoor h2")).length===1 && (await p.getAttribute("#frontDoor","aria-labelledby"))==="fdH");
  ok("two choices: Deal desk and SNL lookup, with plain neutral words", (await t.txt("#fdDesk .fdt"))==="Deal desk ↗" && (await t.txt("#fdDesk .fdw"))==="Deals, bankers and the pipeline" && (await t.txt("#fdSnl .fdt"))==="SNL lookup" && (await t.txt("#fdSnl .fdw"))==="Insurance filings and statutory data");
  const desk=await p.$eval("#fdDesk",a=>({tag:a.tagName, href:a.getAttribute("href"), target:a.target, rel:a.rel, text:a.textContent.replace(/\s+/g," ").trim()}));
  ok("Deal desk: a link to the setting's address, in a new tab, rel noopener noreferrer", desk.tag==="A" && desk.href===DESK && desk.target==="_blank" && desk.rel==="noopener noreferrer", desk);
  ok("Deal desk says it is another site, opens in a new tab and has its own sign-in", /Another site/.test(desk.text) && /new tab/.test(desk.text) && /own sign-in/.test(desk.text), desk.text);
  ok("SNL lookup: a link to the default view when none is remembered", (await p.getAttribute("#fdSnl","href"))==="#filings" && (await t.txt("#fdSnl .fdn"))==="Opens Filings.");
  let c=await t.chrome();
  ok("on the front door: tabs, status line and Ask Claude hidden; account menu and Sign out stay", !c.tabs && !c.strip && !c.ask && c.who && c.out, c);
  let h=await t.home();
  ok("Home is first in the nav, marked as the front door, and the title is a link to it", h.home && h.first && h.current==="page" && h.title && h.titleHref==="#home" && h.titleText===TITLE, h);
  ok("no view is marked as open while the front door shows", (await p.$$('nav.tabs a[data-view][aria-current="page"]')).length===0);
  let st=await t.stored();
  ok("nothing in either browser storage: the front door remembers nothing", !("snl.view" in st[0]) && !Object.keys(st[0]).some(k=>/home|door|desk/i.test(k)) && !Object.keys(st[1]).some(k=>/home|door|desk|view/i.test(k)), st);
  ok("Ask Claude has no screen note on the front door", await p.evaluate(()=>askScreen()===null));
  ok("no sideways scroll at 1440, the two choices side by side", await t.noScroll() && await p.evaluate(()=>{ const a=document.getElementById("fdDesk").getBoundingClientRect(), s=document.getElementById("fdSnl").getBoundingClientRect(); return Math.abs(a.top-s.top)<1 && a.right<=s.left; }));
  await p.screenshot({path:OUTDIR+"/frontdoor-1440.png"});
  ok("nothing about the tracker but the link: its address once, no frame", await p.evaluate(d=>{ const h=document.getElementById("view").outerHTML; return h.split(d).length===2 && !document.querySelector("iframe,embed,object"); }, DESK));
  // Deal desk opens a new tab and records nothing
  let before=JSON.stringify(await t.stored());
  const [popup]=await Promise.all([t.ctx.waitForEvent("page"), p.click("#fdDesk")]); await popup.waitForLoadState().catch(()=>{});
  ok("clicking Deal desk opens the tracker in a new tab, with no opener and no referrer, and this page stays on the front door", popup.url().startsWith(DESK) && await popup.evaluate(()=>window.opener===null && document.referrer==="") && await t.door(), popup.url());
  await popup.close();
  ok("choosing Deal desk is recorded nowhere", JSON.stringify(await t.stored())===before && !t.calls.some(x=>/tracker|deal/i.test(x.raw)));
  ok("the page itself never sent a request to the tracker", t.tracker.length===0 && t.urls.filter(u=>/tracker\.example\.test/.test(u)).length===0 && (await p.evaluate(()=>performance.getEntriesByType("resource").filter(e=>/tracker\.example\.test/.test(e.name)).length))===0);
  // SNL lookup goes in
  await p.click("#fdSnl"); await p.waitForTimeout(400);
  ok("SNL lookup with nothing remembered: the Filings view", !(await t.door()) && (await t.title())===FILINGS && (await t.hash())==="#filings");
  c=await t.chrome();
  ok("tabs, status line and the Ask Claude button are back", c.tabs && c.strip && c.ask, c);
  h=await t.home();
  ok("Home stays first in the nav but is not the open tab; Filings is", h.home && h.first && h.current==="false" && (await p.getAttribute('nav.tabs a[data-view="filings"]',"aria-current"))==="page", h);
  ok("the view is remembered as before, by the view itself", (await t.stored())[0]["snl.view"]==="filings");
  await p.click("#fdHome"); await p.waitForTimeout(400);
  ok("Home in the nav leads back to the front door", await t.door() && (await t.hash())==="#home");
  await t.go("statutory");
  await p.click("#fdTitle"); await p.waitForTimeout(400);
  ok("the title leads back to it too", await t.door());
  ok("SNL lookup now goes to the view used last", (await p.getAttribute("#fdSnl","href"))==="#statutory" && (await t.txt("#fdSnl .fdn"))==="Opens Statutory, where you were last.");
  await p.click("#fdSnl"); await p.waitForTimeout(400);
  ok("and it goes there", (await t.title())===STATUTORY && !(await t.door()));
  // Ask Claude: open on a view, then Home: the panel closes and its button is hidden; nothing about the front door is sent
  await p.click("#askFab"); await p.waitForTimeout(150);
  ok("Ask Claude opens on a view as before", await p.isVisible("#askPanel"));
  await t.go("home");
  ok("going Home closes the panel and hides its button", await t.door() && !(await p.isVisible("#askPanel")) && !(await p.isVisible("#askFab")) && await p.evaluate(()=>!S.ask.open && !document.body.classList.contains("ask-docked")));
  ok("nothing was sent to Ask Claude from the front door", !t.calls.some(x=>x.fn==="snl-chat" && x.body.action==="ask") && !t.calls.some(x=>/Deals, bankers|front door|frontDoor/i.test(x.raw)));
  await t.go("filings");
  await p.click("#askFab"); await p.waitForTimeout(150);
  await p.fill("#ask_input","Which states had rate filings this year?"); await p.click('button[data-act="ask-send"]'); await p.waitForTimeout(300);
  const asked=t.calls.find(x=>x.fn==="snl-chat" && x.body.action==="ask");
  ok("a question asked afterwards carries nothing about the front door or the tracker", asked && !/tracker|Deal desk|Deals, bankers|home/i.test(asked.raw), asked&&asked.raw);
  ok("no page errors", !errs.length, errs);
  await t.ctx.close();

  // ===== 2. remembered view, #home, keyboard =====
  t=await open({config:{dealDeskUrl:DESK}, saved:"statutory", hash:"#home"}); p=t.p;
  ok("#home for Corp Dev with an address: the front door", await t.door() && (await t.hash())==="#home");
  ok("with a remembered view: SNL lookup goes to it", (await p.getAttribute("#fdSnl","href"))==="#statutory" && (await t.txt("#fdSnl .fdn"))==="Opens Statutory, where you were last.");
  st=await t.stored();
  ok("the remembered view is kept as it was, and nothing new is stored", JSON.stringify(st[0])===JSON.stringify({"snl.view":"statutory"}) && !Object.keys(st[1]).some(k=>/home|door|desk|view/i.test(k)), st);
  // Tab order: the title link, then the account controls, then Deal desk, then SNL lookup (the nav is hidden here)
  await p.evaluate(()=>{ document.activeElement && document.activeElement.blur(); window.scrollTo(0,0); });
  const order=[];
  for(let i=0;i<10;i++){ await p.keyboard.press("Tab"); const id=await p.evaluate(()=>document.activeElement.id||document.activeElement.tagName); order.push(id); if(id==="fdSnl") break; }
  ok("Tab order: the title link first, then Deal desk before SNL lookup, nothing from the hidden nav", order[0]==="fdTitle" && order.indexOf("fdDesk")>0 && order.indexOf("fdSnl")===order.indexOf("fdDesk")+1 && !order.some(x=>/^fdHome$|^dealDesk$/.test(x)), order);
  const ring=await p.evaluate(()=>{ const s=getComputedStyle(document.activeElement); return {style:s.outlineStyle, w:parseFloat(s.outlineWidth), sel:document.activeElement.matches(":focus-visible")}; });
  ok("a visible focus ring on the focused choice", ring.sel && ring.style==="solid" && ring.w>=2, ring);
  await p.screenshot({path:OUTDIR+"/frontdoor-focus-1440.png"});
  await p.keyboard.press("Enter"); await p.waitForTimeout(400);
  ok("Enter on SNL lookup goes in", (await t.title())===STATUTORY && !(await t.door()));
  // at a view, Home is the first thing in the nav's tab order
  await p.focus("#fdTitle"); const navOrder=[];
  for(let i=0;i<8;i++){ await p.keyboard.press("Tab"); const r=await p.evaluate(()=>({id:document.activeElement.id||document.activeElement.dataset.view||document.activeElement.tagName, nav:!!document.activeElement.closest("nav.tabs")})); if(r.nav){ navOrder.push(r.id); break; } }
  ok("at a view, Home is the first stop in the nav", navOrder[0]==="fdHome", navOrder);
  await p.keyboard.press("Enter"); await p.waitForTimeout(400);
  ok("Enter on Home: the front door", await t.door());
  await p.focus("#fdSnl"); await p.keyboard.press(" "); await p.waitForTimeout(400);
  ok("Space on SNL lookup goes in too", (await t.title())===STATUTORY && !(await t.door()));
  await t.go("home");
  await p.focus("#fdDesk");
  let [pop2]=await Promise.all([t.ctx.waitForEvent("page",{timeout:3000}).catch(()=>null), p.keyboard.press("Enter")]);
  ok("Enter on Deal desk opens the tracker in a new tab", !!pop2 && pop2.url().startsWith(DESK) && await t.door(), pop2&&pop2.url());
  if(pop2) await pop2.close();
  await p.focus("#fdDesk");
  [pop2]=await Promise.all([t.ctx.waitForEvent("page",{timeout:3000}).catch(()=>null), p.keyboard.press(" ")]);
  ok("Space on Deal desk opens it as well, and the page does not scroll or move", !!pop2 && pop2.url().startsWith(DESK) && await t.door() && (await t.hash())==="#home", pop2&&pop2.url());
  if(pop2) await pop2.close();
  ok("still no request from the page to the tracker", t.tracker.length===0);
  await t.ctx.close();

  // ===== 3. who never sees it =====
  t=await open({config:{dealDeskUrl:DESK}, role:"reader"}); p=t.p;
  ok("a reader, though the address is set: straight in to Filings, as before", !(await t.has("#frontDoor")) && (await t.title())===FILINGS && (await t.stored())[0]["snl.view"]==="filings");
  h=await t.home(); c=await t.chrome();
  ok("a reader: no Home item, the title not a link, tabs and status line as before", !h.home && !h.title && h.titleText===TITLE && c.tabs && c.strip && c.ask, [h,c]);
  await t.go("statutory"); await t.go("home");
  ok("a reader at #home: the view used last, as the bare address does today", !(await t.has("#frontDoor")) && (await t.title())===STATUTORY);
  await t.ctx.close();
  t=await open({}); p=t.p;
  ok("Corp Dev without an address: straight in, no Home, no title link", !(await t.has("#frontDoor")) && (await t.title())===FILINGS && !(await t.home()).home && !(await t.home()).title && (await p.$$("nav.tabs a:not([hidden])")).length===9);
  await t.go("home");
  ok("Corp Dev without an address at #home: the view used last", !(await t.has("#frontDoor")) && (await t.title())===FILINGS);
  await t.ctx.close();
  for(const bad of ["javascript:alert(1)", "http://tracker.example.test/", "https://user:pw@tracker.example.test/", "https://tracker.example.test/a b", "tracker.example.test", "https://tracker.example.test/"+"x".repeat(300), "   "]){
    t=await open({config:{dealDeskUrl:bad}, saved:"statutory"}); p=t.p;
    ok(`Corp Dev with a bad address (${bad.slice(0,40)}): no front door, straight to the view used last, no Home`, !(await t.has("#frontDoor")) && (await t.title())===STATUTORY && !(await t.home()).home && !(await t.home()).title && (await t.chrome()).tabs);
    await t.ctx.close();
  }

  // ===== 4. every address that names a view skips it =====
  t=await open({config:{dealDeskUrl:DESK}, hash:"#filings"}); p=t.p;
  const views=await p.evaluate(()=>VIEWS.slice());
  ok("the views this site has are all known here", views.length>=10, views);
  const met=[];
  for(const v of views){ await t.go(v); if(await t.has("#frontDoor")) met.push(v); else if(!(await t.chrome()).tabs) met.push(v+":tabs"); }
  ok("every view's address goes straight to that view", met.length===0, met);
  await t.go("ask"); await p.waitForTimeout(150);
  ok("the old #ask address opens the panel over the view used last, as before", !(await t.has("#frontDoor")) && await p.isVisible("#askPanel"));
  await t.go("nowhere");
  ok("an unknown address: the view used last, as before", !(await t.has("#frontDoor")));
  await t.ctx.close();
  for(const v of ["statutory","profile","combination"]){
    t=await open({config:{dealDeskUrl:DESK}, hash:`#${v}?find=${ENC}`}); p=t.p;
    const filled=await p.evaluate(v=>v==="statutory"?statFind().q:v==="profile"?S.pf.find.q:S.cb.target.find.q, v);   // Combination: the target's box (no base set here, so no find runs)
    ok(`#${v}?find= from the tracker skips the front door and fills the box as before`, !(await t.has("#frontDoor")) && (await t.hash())==="#"+v && filled==="Calloway Zed" && (await t.chrome()).tabs, [await t.hash(), filled]);
    await t.ctx.close();
  }

  // ===== 5. sign-in routes, and signing out then in as someone else =====
  t=await open({config:{dealDeskUrl:DESK}, signedOut:true}); p=t.p;
  ok("signed out: the sign-in form, no front door, no Home, no title link", await p.isVisible("#loginForm") && !(await t.has("#frontDoor")) && !(await t.home()).home && !(await t.home()).title);
  const pre=JSON.stringify(await t.stored());
  await p.fill("#li_user","corpdev1"); await p.fill("#li_pw","correct horse battery"); await p.press("#li_pw","Enter"); await p.waitForTimeout(500);
  ok("password route, Corp Dev: the front door after sign-in", await t.door() && (await t.home()).home);
  ok("password route: sign-in and the front door stored nothing new", JSON.stringify(await t.stored())===pre, [pre, await t.stored()]);
  await p.evaluate(()=>signOut()); await p.waitForTimeout(400);
  ok("signed out: Home and the title link gone with the login", await p.isVisible("#loginForm") && !(await t.home()).home && !(await t.home()).title && (await t.home()).titleText===TITLE);
  await p.fill("#li_user","reader2"); await p.fill("#li_pw","correct horse battery"); await p.press("#li_pw","Enter"); await p.waitForTimeout(500);
  ok("in again as a reader: straight in to Filings, no front door, no Home, no title link", !(await t.has("#frontDoor")) && (await t.title())===FILINGS && !(await t.home()).home && !(await t.home()).title && (await t.chrome()).tabs && (await t.chrome()).ask, [await t.title(), await t.home(), await t.chrome()]);
  await p.evaluate(()=>signOut()); await p.waitForTimeout(400);
  await p.fill("#li_user","corpdev1"); await p.fill("#li_pw","correct horse battery"); await p.press("#li_pw","Enter"); await p.waitForTimeout(500);
  ok("and in again as Corp Dev: the front door again, SNL lookup to the view the reader used", await t.door() && (await p.getAttribute("#fdSnl","href"))==="#filings");
  await t.ctx.close();
  t=await open({config:{dealDeskUrl:DESK}, cf:true, wait:700}); p=t.p;
  ok("Cloudflare sign-on, Corp Dev: the front door once Cloudflare's sign-in is known", t.sessions===1 && await t.door() && (await t.home()).home && !(await t.chrome()).tabs);
  ok("Cloudflare sign-on: account menu and Sign out stay, nothing stored", (await t.chrome()).who && !("snl.view" in (await t.stored())[0]));
  await p.click("#fdSnl"); await p.waitForTimeout(400);
  ok("Cloudflare sign-on: SNL lookup goes in", (await t.title())===FILINGS);
  await t.ctx.close();
  t=await open({config:{dealDeskUrl:DESK}, cf:true, role:"reader", wait:700}); p=t.p;
  ok("Cloudflare sign-on, a reader: straight in, no Home", !(await t.has("#frontDoor")) && (await t.title())===FILINGS && !(await t.home()).home);
  await t.ctx.close();

  // ===== 6. 390 wide, and a hostile organisation name =====
  t=await open({config:{dealDeskUrl:DESK, orgName:'Nonesuch <img src=x onerror="window.__pwn=1"> & Co'}, width:390}); p=t.p;
  ok("a hostile organisation name is the heading, as text", (await p.$eval("#fdH",e=>e.textContent))==='Nonesuch <img src=x onerror="window.__pwn=1"> & Co' && !(await t.has("#frontDoor img")) && !(await p.evaluate(()=>window.__pwn)));
  ok("with a name set, the lead line asks where to go", (await t.txt("#frontDoor > p")).startsWith("Where would you like to go?"));
  const g=await p.evaluate(()=>["fdDesk","fdSnl","fdH"].map(id=>{ const r=document.getElementById(id).getBoundingClientRect(); return {id, l:r.left, r:r.right, t:r.top, b:r.bottom}; }));
  ok("390: the two choices stacked, whole and in sight, no sideways scroll", g.every(x=>x.l>=0 && x.r<=390) && g[1].t>=g[0].b && await t.noScroll(), g);
  await p.screenshot({path:OUTDIR+"/frontdoor-390.png", fullPage:true});
  await p.click("#fdSnl"); await p.waitForTimeout(400);
  ok("390: after going in, Home is in the nav and nothing scrolls sideways", (await t.home()).first && await t.noScroll() && await p.evaluate(()=>{ const r=document.getElementById("fdHome").getBoundingClientRect(); return r.left>=0 && r.right<=390; }));
  await p.screenshot({path:OUTDIR+"/frontdoor-nav-390.png"});
  await t.ctx.close();

  ok("no page errors", !errs.length, errs);
  await b.close();
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail?1:0);
})().catch(e=>{ console.error(e); process.exit(1); });
