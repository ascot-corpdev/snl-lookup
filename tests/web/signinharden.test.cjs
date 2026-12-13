// Sign-in hardening on the page: the Recent sign-ins card (Corp Dev, Cloudflare sign-on only) adds one plain line
// saying how many logins still sign in under their own email address, only when there are some; and the page's own
// request for its session is a same-origin POST, which carries the Origin header the Worker now requires. Every
// person here is made up.
const OUTDIR=require("path").join(__dirname,"../out"); require("fs").mkdirSync(OUTDIR,{recursive:true});
const { chromium } = require("playwright"); const fs=require("fs"); const path=require("path");
const WEB=path.join(__dirname,"../../web"); const MOCK=fs.readFileSync(__dirname+"/mock-supabase.js","utf8"); const BASE="http://localhost:8123/";
const FIX=n=>JSON.parse(fs.readFileSync(path.join(__dirname,"../fixtures",n),"utf8"));
const STATUS=FIX("web_status.json"), STAT=FIX("web_statutory.json");
const SB="https://a.supabase.co", FNS=SB+"/functions/v1/";
const CF='window.SNL_CONFIG={"supabaseUrl":"https://a.supabase.co","supabaseAnonKey":"sb_publishable_k","orgName":"","signOn":"cloudflare"};';
const PW='window.SNL_CONFIG={supabaseUrl:"https://a.supabase.co/",supabaseAnonKey:"sb_publishable_k",usernameDomain:"snl-lookup.test"};';
const NOW=Date.parse("2026-11-13T12:00:00Z");
const ON={recorded:true, notices:{on:true, why:null, recipients:2, fromSet:true}, keepDays:90};
let pass=0, fail=0; const ok=(n,c,x)=>{ if(c) pass++; else { fail++; console.log("FAIL "+n+"  "+JSON.stringify(x)); } };

(async()=>{
  const b=await chromium.launch(); const errs=[];
  async function open({config=CF, viewport={width:1440,height:900}, role="corpdev", status={status:200, body:ON}}={}){
    const ctx=await b.newContext({viewport, timezoneId:"UTC"}); const p=await ctx.newPage(); p.on("pageerror",e=>errs.push(String(e)));
    await p.clock.setFixedTime(new Date(NOW));
    const t={p, calls:[], sessions:[]};
    await p.route("**/*",async r=>{ const req=r.request(), u=req.url();
      const J=(s,o)=>r.fulfill({status:s,contentType:"application/json",headers:{"access-control-allow-origin":"*","access-control-allow-headers":"*"},body:JSON.stringify(o)});
      if(req.method()==="OPTIONS") return r.fulfill({status:200,headers:{"access-control-allow-origin":"*","access-control-allow-headers":"*","access-control-allow-methods":"*"}});
      if(u===BASE+"auth/session"){ t.sessions.push({method:req.method(), headers:await req.allHeaders()});
        return J(200,{accessToken:"tok-1", expiresAt:0, expiresIn:3600, profile:{id:"u1", email:role==="corpdev"?"owner@example.test":"sam.reader@example.test", username:"x", displayName:role==="corpdev"?"Owner":"Sam Reader", role}}); }
      if(u.startsWith(FNS)){ const fn=u.slice(FNS.length), body=JSON.parse(req.postData()||"{}"); t.calls.push({fn, body});
        if(fn==="snl-signin" && body.action==="status") return J(status.status, status.body);
        if(fn==="snl-filings" && body.action==="status") return J(200,{...STATUS, role});
        if(fn==="snl-filings" && body.action==="reference") return J(200,FIX("web_reference.json"));
        if(fn==="snl-statutory" && body.action==="status") return J(200,STAT.statusOff);
        return J(400,{error:"bad",message:"Unknown action."}); }
      if(u.startsWith(SB+"/rest/v1/")||u.startsWith(SB+"/storage/v1/")) return J(200,[]);
      if(/supabase\.js/.test(u)) return r.fulfill({contentType:"application/javascript",body:MOCK});
      if(/config\.js/.test(u)) return r.fulfill({contentType:"application/javascript",body:config});
      if(u.startsWith(BASE)) return r.fulfill({contentType:"text/html",body:fs.readFileSync(WEB+"/index.html","utf8")}); return r.fulfill({status:404,body:""});});
    await p.addInitScript(o=>{ window.__opts=o; },{role, signins:true, seed:[]});
    await p.goto(BASE); await p.waitForTimeout(400);
    t.txt=async sel=>((await p.textContent(sel).catch(()=>""))||"").replace(/\s+/g," ").trim();
    t.noScroll=async()=>p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth);
    t.openCard=async()=>{ await p.click("#whoDot"); await p.waitForTimeout(100); await p.click("#siMenu"); await p.waitForTimeout(300); };
    return t;
  }

  // ----- the session request carries the page's own origin -----
  let t=await open(), p=t.p;
  ok("the page asks the Worker for its session with a POST that carries its own origin (what the Worker checks)", t.sessions.length>=1 && t.sessions.every(s=>s.method==="POST" && s.headers.origin===BASE.replace(/\/$/,"")), t.sessions.map(s=>[s.method, s.headers.origin]));

  // ----- Corp Dev, logins still to move -----
  await p.context().close();
  t=await open({status:{status:200, body:{...ON, logins:{moved:5, notMoved:3}}}}); p=t.p; await t.openCard();
  ok("logins still to move: one plain line says how many and what happens", (await t.txt("#siMoves"))==="3 logins still sign in under their own email address. Each moves at that person's next sign-in.", await t.txt("#siMoves"));
  ok("the line sits under the notices line, in the card", await p.evaluate(()=>{ const n=document.getElementById("siNotices"), m=document.getElementById("siMoves"); return !!n && !!m && n.nextElementSibling===m && !!m.closest("#siPanel"); }));
  ok("the line names no one and no address", !(await t.txt("#siMoves")).includes("@"));
  await p.screenshot({path:OUTDIR+"/signinharden-1440.png"});
  ok("1440 wide: no sideways scroll", await t.noScroll());
  await p.setViewportSize({width:390,height:844}); await p.waitForTimeout(200);
  await p.evaluate(()=>document.getElementById("siPanel").scrollIntoView());
  await p.screenshot({path:OUTDIR+"/signinharden-390.png"});
  ok("390 wide: no sideways scroll", await t.noScroll());
  await p.context().close();

  t=await open({status:{status:200, body:{...ON, logins:{moved:5, notMoved:1}}}}); p=t.p; await t.openCard();
  ok("one login still to move: the line in the singular", (await t.txt("#siMoves"))==="1 login still signs in under its own email address. It moves at that person's next sign-in.", await t.txt("#siMoves"));
  await p.context().close();

  for(const [label, body] of [["none left to move", {...ON, logins:{moved:5, notMoved:0}}], ["an older function that gives no counts", ON], ["counts that aren't a number", {...ON, logins:{moved:"x", notMoved:"<b>3</b>"}}]]){
    t=await open({status:{status:200, body}}); p=t.p; await t.openCard();
    ok(`${label}: no line about the move`, !(await p.$("#siMoves")) && (await t.txt("#siNotices")).startsWith("Email notices are on"), await t.txt("#siPanel"));
    await p.context().close();
  }

  // ----- readers and the password copy never see it -----
  t=await open({role:"reader", status:{status:200, body:{...ON, logins:{moved:5, notMoved:3}}}}); p=t.p;
  await p.evaluate(()=>siOpen()); await p.waitForTimeout(300);
  ok("reader: no card, no line, and no status asked for", !(await p.$("#siPanel")) && !(await p.$("#siMoves")) && !t.calls.some(c=>c.fn==="snl-signin"));
  await p.context().close();

  t=await open({config:PW, status:{status:200, body:{...ON, logins:{moved:5, notMoved:3}}}}); p=t.p;
  ok("password sign-in (GitHub Pages copy): never asks the Worker for a session, and shows no line", t.sessions.length===0 && !(await p.$("#siMoves")));
  await p.context().close();

  ok("no page errors", errs.length===0, errs);
  await b.close();
  console.log(`${pass} passed, ${fail} failed`); process.exit(fail?1:0);
})().catch(e=>{ console.error(e); console.log(`${pass} passed, ${fail+1} failed`); process.exit(1); });
