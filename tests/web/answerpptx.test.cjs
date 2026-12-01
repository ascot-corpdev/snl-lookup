// An Ask Claude answer as a PowerPoint file: "Export to PowerPoint" under each finished answer, beside "Export to Word"
// (renamed from "Export answer") and "Copy answer". The real zip library, deck.js, profile-slides.js and built-in
// template are served from the repository, so the file downloaded is the real one: it is opened with JSZip and its
// slide XML read in the page. Covers the slide order for a short answer, a long answer with headings, a table of many
// rows, a table of many columns, limits and sources with quotes, and a very long question; every answer line present
// exactly once; every shape inside the slide and above the source line; text never below 13pt; the header row on
// every table slide; bold kept; hostile text kept as text in well-formed XML; the file passing SNLDeck.inspect; your
// own template used when you have one; the libraries or template failing; double clicks; the Word button; no
// function call and nothing in browser storage; and the panel at 1440px and the phone sheet at 390px.
const OUTDIR=require("path").join(__dirname,"../out"); require("fs").mkdirSync(OUTDIR,{recursive:true});
const { chromium } = require("playwright"); const fs=require("fs"); const path=require("path"); const JSZip=require("jszip");
const ROOT=path.join(__dirname,"../.."), WEB=path.join(ROOT,"web"); const MOCK=fs.readFileSync(__dirname+"/mock-supabase.js","utf8"); const BASE="http://localhost:8123/";
const FIX=n=>JSON.parse(fs.readFileSync(path.join(__dirname,"../fixtures",n),"utf8"));
const STATUS=FIX("web_status.json"), REFS=FIX("web_reference.json"), A=FIX("answerpptx_answers.json");
const STANDIN=fs.readFileSync(path.join(ROOT,"tests/fixtures/standin-template.pptx"));
const FNS="https://a.supabase.co/functions/v1/";
const CONFIG='window.SNL_CONFIG={supabaseUrl:"https://a.supabase.co",supabaseAnonKey:"sb_publishable_k",usernameDomain:"snl-lookup.test"};';
const JSZIP_URL="https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js", DOCX_URL="https://cdn.jsdelivr.net/npm/docx@9.5.1/dist/index.iife.min.js";
const PPTX="application/vnd.openxmlformats-officedocument.presentationml.presentation";
const FAKE_DOCX='(function(){ const mk=type=>function(o){ return Object.assign({type},o); }; window.docx={Document:mk("Document"),Paragraph:mk("Paragraph"),TextRun:mk("TextRun"),Table:mk("Table"),TableRow:mk("TableRow"),TableCell:mk("TableCell"),'
  +'HeadingLevel:{HEADING_2:"Heading2"},WidthType:{PERCENTAGE:"pct"},ShadingType:{CLEAR:"clear"},Packer:{toBlob:d=>Promise.resolve(new Blob([JSON.stringify(d)],{type:"application/json"}))}}; })();';
const NOW=Date.parse("2026-11-13T12:00:00Z");
const copy=o=>JSON.parse(JSON.stringify(o));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const norm=s=>String(s).replace(/\s+/g," ").trim();
let pass=0, fail=0; const ok=(n,c,x)=>{ if(c) pass++; else { fail++; console.log("FAIL "+n+"  "+JSON.stringify(x===undefined?"":x).slice(0,900)); } };
const SOURCE="Source: Claude's answer from S&P Global Market Intelligence data, asked 13 Nov 2026. Check it against the sources before use.";
const FALLBACK=" Or use Export to Word to download it as a Word document instead.";

// ----- the answers, made from the fixture -----
const WORDS=["Calloway","homeowners","filing","Florida","deductible","reinsurance","coastal","premium","rate","memorandum","Georgia","surplus"];
const para=(i,n)=>{ let s=`Paragraph ${i}:`, k=i; while(s.length<n) s+=" "+WORDS[(k++)%WORDS.length]; return s+"."; };
function shortAnswer(){ return copy(A.short.result); }
function headingsAnswer(){
  const H=A.headings, ans=[{text:H.intro, cites:[]}];
  for(let i=1;i<=9;i++) ans.push({text:para(i, 520), cites:i===2?[1]:[]});
  H.sections.forEach((s,k)=>{ ans.push({text:"## "+s.heading, cites:[]}); ans.push({text:s.lead, cites:H.cites});
    s.bullets.forEach(b=>ans.push({text:"- "+b, cites:[]}));
    if(k===0) for(let i=10;i<=18;i++) ans.push({text:para(i, 300), cites:[]});
    if(k===2) ans.push({text:"Paragraph 99: "+Array.from({length:40},(_,j)=>H.sentence+" ("+(j+1)+")").join(". ")+".", cites:[1]}); });
  return {answer:ans, sources:copy(A.sourcesWithQuotes), table:null, lookups:[], caps:[]};
}
function rowsTable(n){ const T=A.table, rows=[];
  for(let i=1;i<=n;i++){ const r=copy(T.row); r[0]=["Calloway Insurance Co","Calloway Home Co","Calloway Coastal Co","Tarrow Mutual Insurance Co"][i%4]+" "+i; r[4]=i%7===0?"":String((100+i*1.7).toFixed(1)); r[5]="CALL-99000"+String(1000+i); rows.push(r); }
  return {title:T.title, columns:T.columns, rows, notes:T.notes}; }
function tableAnswer(){ return {answer:[{text:"Here are the **homeowners** rate filings, newest first.", cites:[]}], sources:[], table:rowsTable(60), lookups:[], caps:[]}; }
function wideAnswer(){ return {answer:[{text:"The figures by company are below.", cites:[]}], sources:[], table:copy(A.wide), lookups:[], caps:[]}; }
function capsAnswer(){ return {answer:[{text:"**Partly.** Two of the three filings mention wind deductibles.", cites:[1,2]}, {text:"- Calloway Coastal Co: higher reinsurance costs.", cites:[1]}], sources:copy(A.sourcesWithQuotes), table:null, lookups:[], caps:copy(A.caps)}; }
const EVIL='<script>window.__xss=1</script> & "q" \'a\' ]]> <b>x</b>';
function hostileAnswer(){ return {answer:[{text:"**Bold & <b>safe</b>** then "+EVIL, cites:[1]}, {text:"## Heading "+EVIL, cites:[]}, {text:"- Bullet "+EVIL, cites:[]}],
  sources:[{n:1, title:"Title "+EVIL, company:"Calloway <i>Co</i>", state:"FL", trackingNumber:"CALL-990000099", pages:"1", startPage:1, quote:"Quote "+EVIL}],
  table:{title:"Table "+EVIL, columns:["Name "+EVIL, "Value"], rows:[[EVIL, "1.5"], ["=1+2", ""]], notes:["Note "+EVIL]}, lookups:[], caps:["Cap "+EVIL]}; }

// ----- reading a downloaded deck: slides in order, each read in the page with DOMParser -----
async function slidesOf(buf){
  const z=await JSZip.loadAsync(buf), pres=await z.file("ppt/presentation.xml").async("string"), rels=await z.file("ppt/_rels/presentation.xml.rels").async("string");
  const target={}; for(const m of rels.matchAll(/<Relationship [^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)) target[m[1]]=m[2];
  for(const m of rels.matchAll(/<Relationship [^>]*Target="([^"]+)"[^>]*Id="([^"]+)"/g)) target[m[2]]=m[1];
  const ids=[...pres.matchAll(/<p:sldId [^>]*r:id="([^"]+)"/g)].map(m=>m[1]);
  const xml=[]; for(const id of ids) xml.push(await z.file("ppt/"+target[id].replace(/^\.?\//,"")).async("string"));
  return {zip:z, xml, layouts:Object.keys(z.files).filter(n=>/^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(n)).length};
}
const READ=xmls=>xmls.map(x=>{
  const A="http://schemas.openxmlformats.org/drawingml/2006/main", P="http://schemas.openxmlformats.org/presentationml/2006/main", E=914400;
  const d=new DOMParser().parseFromString(x,"application/xml"); if(d.getElementsByTagName("parsererror").length) return {bad:true};
  const tree=d.getElementsByTagNameNS(P,"spTree")[0], out={bad:false, title:"", shapes:[]};
  const paras=el=>[...el.getElementsByTagNameNS(A,"p")].map(p=>({text:[...p.getElementsByTagNameNS(A,"t")].map(t=>t.textContent).join(""), algn:(p.getElementsByTagNameNS(A,"pPr")[0]||{getAttribute:()=>null}).getAttribute("algn"),
    bullet:!!p.getElementsByTagNameNS(A,"buChar").length, runs:[...p.getElementsByTagNameNS(A,"r")].map(r=>{ const pr=r.getElementsByTagNameNS(A,"rPr")[0]; return {t:r.getElementsByTagNameNS(A,"t")[0].textContent, b:pr.getAttribute("b")==="1", i:pr.getAttribute("i")==="1", sz:+pr.getAttribute("sz")}; })}));
  for(const el of [...tree.children]){
    if(el.localName!=="sp" && el.localName!=="graphicFrame") continue;
    const name=el.getElementsByTagNameNS(P,"cNvPr")[0].getAttribute("name"), ph=el.getElementsByTagNameNS(P,"ph")[0];
    const off=el.getElementsByTagNameNS(A,"off")[0], ext=el.getElementsByTagNameNS(A,"ext")[0];
    const s={name, ph:ph?ph.getAttribute("type"):null, box:off?[+off.getAttribute("x")/E, +off.getAttribute("y")/E, +ext.getAttribute("cx")/E, +ext.getAttribute("cy")/E]:null, paras:[], table:null};
    if(el.localName==="graphicFrame") s.table=[...el.getElementsByTagNameNS(A,"tr")].map(tr=>[...tr.getElementsByTagNameNS(A,"tc")].map(tc=>{ const p=paras(tc)[0]; return {text:p.text, algn:p.algn, b:p.runs.every(r=>r.b), sz:p.runs[0]?p.runs[0].sz:0}; }));
    else s.paras=paras(el);
    if(s.ph==="title"||s.ph==="ctrTitle") out.title=s.paras.map(p=>p.text).join(" ");
    if(s.ph==="subTitle") out.subtitle=s.paras.map(p=>p.text).join(" ");
    if(s.ph==="body") out.kicker=s.paras.map(p=>p.text).join(" ");
    if(s.ph==="sldNum") out.number=true;
    out.shapes.push(s);
  }
  return out;
});

(async()=>{
  const b=await chromium.launch(); const errs=[];
  async function open(width=1440, opts={}){
    const ctx=await b.newContext({viewport:{width,height:width<500?844:900}, timezoneId:"UTC", acceptDownloads:true}); const p=await ctx.newPage(); p.on("pageerror",e=>errs.push(String(e)));
    await p.clock.setFixedTime(new Date(NOW));
    const t={p, ctx, jobs:0, calls:[], reqs:[], loads:{jszip:0, deck:0, slides:0, builtin:0, docx:0}, failLib:{}, delayLib:0};
    await p.route("**/*",async r=>{ const req=r.request(), u=req.url(); t.reqs.push(u);
      if(u.startsWith(FNS)){ const fn=u.slice(FNS.length), body=JSON.parse(req.postData()||"{}"); t.calls.push(fn+":"+body.action);
        const J=(status,o)=>r.fulfill({status,contentType:"application/json",headers:{"access-control-allow-origin":"*"},body:JSON.stringify(o)}).catch(()=>{});
        if(fn==="snl-filings" && body.action==="status") return J(200,{...copy(STATUS), role:"corpdev", claude:{configured:true}});
        if(fn==="snl-filings" && body.action==="reference") return J(200,REFS);
        if(fn==="snl-chat" && body.action==="ask") return J(202,{jobId:"job-"+(++t.jobs)});
        return J(400,{error:"bad",message:"Unknown action."}); }
      const lib=(k,file,type)=>{ t.loads[k]++; return (t.delayLib?new Promise(res=>setTimeout(res,t.delayLib)):Promise.resolve()).then(()=>t.failLib[k] ? r.fulfill({status:404,body:""}) : r.fulfill({contentType:type, body:fs.readFileSync(file)})); };
      if(u===JSZIP_URL) return lib("jszip", path.join(ROOT,"node_modules/jszip/dist/jszip.min.js"), "application/javascript");
      if(u===BASE+"deck.js") return lib("deck", path.join(WEB,"deck.js"), "application/javascript");
      if(u===BASE+"profile-slides.js") return lib("slides", path.join(WEB,"profile-slides.js"), "application/javascript");
      if(u===BASE+"template-builtin.pptx") return lib("builtin", path.join(WEB,"template-builtin.pptx"), PPTX);
      if(u===DOCX_URL){ t.loads.docx++; return r.fulfill({contentType:"application/javascript",body:FAKE_DOCX}); }
      if(/supabase\.js/.test(u)) return r.fulfill({contentType:"application/javascript",body:MOCK});
      if(/config\.js/.test(u)) return r.fulfill({contentType:"application/javascript",body:CONFIG});
      if(u.startsWith(BASE)) return r.fulfill({contentType:"text/html",body:fs.readFileSync(WEB+"/index.html","utf8")}); return r.fulfill({status:404,body:""});});
    await p.addInitScript(o=>{ window.__opts=o; window.__blobs=[]; const c=URL.createObjectURL; URL.createObjectURL=x=>{ if(x instanceof Blob) window.__blobs.push({type:x.type, size:x.size}); return c.call(URL,x); }; },opts);
    await p.goto(BASE+"#filings"); await p.waitForTimeout(450);
    await p.evaluate(()=>{ TIMING.poll=100; });
    await p.click("#askFab"); await p.waitForTimeout(120);
    t.txt=async sel=>((await p.textContent(sel).catch(()=>""))||"").replace(/\s+/g," ").trim();
    t.ask=async(q,result)=>{ await p.fill("#ask_input",q); await p.click('button[data-act="ask-send"]'); await p.waitForTimeout(250);
      await p.evaluate(([i,pa])=>{ __mock.setJob(i,pa); },["job-"+t.jobs,{status:"done", partial:null, result}]); await p.waitForTimeout(300); return t.jobs-1; };
    t.download=async(click,timeout=15000)=>{ const [d]=await Promise.all([p.waitForEvent("download",{timeout}), click()]); return {name:d.suggestedFilename(), buf:fs.readFileSync(await d.path())}; };
    t.pptx=async ti=>{ const d=await t.download(()=>p.click(`#turn-${ti} [data-act="answer-pptx"]`)); const s=await slidesOf(d.buf); return {...d, ...s, slides:await p.evaluate(READ, s.xml)}; };
    t.noScroll=async()=>p.evaluate(()=>{ const b=document.getElementById("askBody"); return document.documentElement.scrollWidth<=window.innerWidth && (!b || b.scrollWidth<=b.clientWidth); });
    t.stored=async()=>p.evaluate(()=>{ const o={}; for(const s of [localStorage, sessionStorage]) for(let i=0;i<s.length;i++){ const k=s.key(i); o[(s===localStorage?"l:":"s:")+k]=s.getItem(k); } return o; });
    return t;
  }
  // ----- checks that hold for every deck -----
  const body=s=>s.shapes.filter(x=>!x.ph && x.name!=="Source");
  const sourceOf=s=>s.shapes.filter(x=>x.name==="Source").map(x=>x.paras.map(p=>p.text).join(" ")).join("");
  function every(label, d){
    ok(`${label}: the file is named and dated`, d.name==="snl-answer-2026-11-13.pptx", d.name);
    ok(`${label}: every slide is well-formed XML`, d.slides.every(s=>!s.bad));
    const [cover, ...rest]=d.slides;
    ok(`${label}: a cover with the profile's kicker and a sentence-case title`, cover.kicker==="Corporate development | November 2026" && cover.title==="Answer from Claude" && !cover.number, [cover.kicker, cover.title]);
    ok(`${label}: a source line on every content slide, with the date asked`, rest.every(s=>sourceOf(s)===SOURCE) && !sourceOf(cover), rest.map(sourceOf));
    ok(`${label}: a slide number on every content slide`, rest.every(s=>s.number));
    const out=[]; rest.forEach((s,i)=>s.shapes.forEach(x=>{ if(!x.box) return; const [X,Y,W,H]=x.box;
      if(X<0 || Y<0 || X+W>13.334 || Y+H>7.5) out.push([i+2, x.name, "off the slide", x.box]);
      if(!x.ph && x.name!=="Source" && (Y<1.29 || Y+H>6.56)) out.push([i+2, x.name, "outside the content area", x.box]); }));
    ok(`${label}: every shape inside the slide, and the content between the title and the source line, by the estimate`, out.length===0, out);
    const small=[]; rest.forEach((s,i)=>body(s).forEach(x=>x.paras.forEach(p=>p.runs.forEach(r=>{ if(r.sz<1300) small.push([i+2, x.name, r.sz, r.t.slice(0,30)]); }))));
    ok(`${label}: answer text is never below 13pt`, small.length===0, small);
    ok(`${label}: no slide title runs past one line by the estimate (65 characters at most)`, rest.every(s=>s.title.length<=65 && s.title.length>0), rest.map(s=>s.title));
    ok(`${label}: no em dashes in what the site wrote`, d.slides.every(s=>!s.title.includes("—") && !sourceOf(s).includes("—") && !(s.kicker||"").includes("—")));
  }
  const titles=d=>d.slides.map(s=>s.title);
  const bodyText=(d, pick)=>d.slides.filter((s,i)=>i>0 && (!pick || pick(s))).map(s=>body(s).filter(x=>!x.table).map(x=>x.paras.map(p=>p.text).join("\n")).join("\n")).join("\n");
  const countIn=(hay, needle)=>hay.split(needle).length-1;
  // an answer line as the Word export writes it: markdown bold and bullet marks gone, citation marks after a space
  const wordLine=s=>norm(s.text.replace(/^\s*(?:[-*•]|\d+\.)\s+/,"").replace(/^#{1,4}\s+/,"").replace(/\*\*(.+?)\*\*/g,"$1"))+(s.cites&&s.cites.length?" "+s.cites.map(n=>`[${n}]`).join(""):"");
  const tables=d=>d.slides.map((s,i)=>({i, title:s.title, t:s.shapes.find(x=>x.table)})).filter(x=>x.t);

  // ===== (a) a short answer: cover, answer, sources =====
  let t=await open(); let p=t.p;
  const tiShort=await t.ask(A.short.question, shortAnswer());
  const storedBefore=await t.stored();
  const acts=await p.$$eval(`#turn-${tiShort} .ansacts button`,l=>l.map(x=>[x.textContent, x.dataset.act, x.title]));
  ok("three buttons under a finished answer, Word and PowerPoint as a pair", same(acts.map(a=>a[0]),["Export to Word","Export to PowerPoint","Copy answer"]) && same(acts.map(a=>a[1]),["answer-export","answer-pptx","answer-copy"]), acts);
  ok("the buttons' titles say what each download holds and that it is made in the browser", acts[0][2]==="Downloads the question, answer, table and sources as one Word document, made in your browser" && acts[1][2]==="Downloads the question, answer, table and sources as PowerPoint slides on the team's template, made in your browser", acts);
  ok("nothing for the slides is fetched before the first click", t.loads.jszip+t.loads.deck+t.loads.slides===0 && await p.evaluate(()=>window.SNLDeck===undefined));
  const callsBefore=t.calls.length, reqsBefore=t.reqs.length;
  t.delayLib=500;
  const pending=t.download(()=>p.click(`#turn-${tiShort} [data-act="answer-pptx"]`));
  await p.waitForTimeout(200);
  ok("a toast while the libraries load the first time", (await t.txt("#toastRoot"))==="Getting the PowerPoint export ready…", await t.txt("#toastRoot"));
  let dl=await pending; t.delayLib=0;
  let d={...dl, ...(await slidesOf(dl.buf))}; d.slides=await p.evaluate(READ, d.xml);
  ok("the toast goes once the file is ready", (await t.txt("#toastRoot"))==="");
  ok("the slide builder is loaded once, as the profile loads it: zip library, deck.js, profile-slides.js, and the built-in template", t.loads.jszip===1 && t.loads.deck===1 && t.loads.slides===1 && t.loads.builtin===1, t.loads);
  ok("no function is called by the export", t.calls.length===callsBefore, t.calls.slice(callsBefore));
  ok("nothing else is fetched: only the libraries and the template", t.reqs.slice(reqsBefore).every(u=>[JSZIP_URL, BASE+"deck.js", BASE+"profile-slides.js", BASE+"template-builtin.pptx"].includes(u) || u.startsWith("blob:")), t.reqs.slice(reqsBefore));
  ok("the file handed to the browser is a PowerPoint file", (await p.evaluate(()=>__blobs)).filter(x=>x.type===PPTX).length===1);
  every("short", d);
  ok("short: cover, answer, sources", same(titles(d),["Answer from Claude","Answer","Sources"]), titles(d));
  ok("short: the cover has the whole question and the day it was asked", d.slides[0].subtitle===A.short.question+" | Asked 13 Nov 2026", d.slides[0].subtitle);
  const shortLines=A.short.result.answer.map(wordLine), shortBody=bodyText(d, s=>s.title==="Answer");
  ok("short: every answer line once, in order, citation marks as [1]", shortLines.every(l=>countIn(shortBody,l)===1) && shortBody.indexOf(shortLines[0])<shortBody.indexOf(shortLines[2]), shortBody);
  const ansShapes=body(d.slides[1]);
  ok("short: the first line is a paragraph and the next two are bullets", ansShapes.length===2 && !ansShapes[0].paras[0].bullet && ansShapes[1].paras.length===2 && ansShapes[1].paras.every(x=>x.bullet), ansShapes.map(x=>x.paras.map(q=>[q.text, q.bullet])));
  ok("short: bold kept where Claude marked it, and only there", same(ansShapes[0].paras[0].runs.filter(r=>r.b).map(r=>r.t),["Yes."]) && same(ansShapes[1].paras[0].runs.filter(r=>r.b).map(r=>r.t),["Calloway Insurance Co:"]) && ansShapes[0].paras[0].runs.filter(r=>!r.b).length===2, ansShapes[0].paras[0].runs);
  const srcText=bodyText(d, s=>s.title==="Sources");
  ok("short: each source as the Word export writes it: number and title, then company, state, filing number and pages, then the quote", srcText===["[1] Homeowners HO-3 policy form","Calloway Insurance Co · FL · CALL-990000001 · pages 3-4","“This form applies to dwellings insured under the middle market program.”","[2] Homeowners HO-5 policy form","Calloway Home Co · FL · CALL-990000002 · page 7"].join("\n"), srcText);
  const inspected=await p.evaluate(async b64=>SNLDeck.inspect(Uint8Array.from(atob(b64),c=>c.charCodeAt(0)).buffer), d.buf.toString("base64"));
  ok("the file opens with SNLDeck.inspect: widescreen, three slides", inspected.ok===true && inspected.slides===3 && inspected.widthIn===13.33, inspected);
  ok("built on the built-in template when nobody has uploaded one", d.layouts===2, d.layouts);
  fs.writeFileSync(OUTDIR+"/answerpptx-short.pptx", d.buf);

  // ----- double clicks make one file -----
  const before=(await p.evaluate(()=>__blobs)).length; let downloads=0; const onDl=()=>downloads++; p.on("download", onDl);
  await p.dblclick(`#turn-${tiShort} [data-act="answer-pptx"]`); await p.waitForTimeout(1500); p.off("download", onDl);
  ok("a double click makes one file", downloads===1 && (await p.evaluate(()=>__blobs)).length===before+1, [downloads]);
  ok("nothing is put in browser storage by the export", same(await t.stored(), storedBefore), [storedBefore, await t.stored()]);
  ok("a second export doesn't load anything again", t.loads.jszip===1 && t.loads.deck===1 && t.loads.slides===1 && t.loads.builtin===1, t.loads);

  // ----- the Word button, renamed, makes the same document -----
  dl=await t.download(()=>p.click(`#turn-${tiShort} [data-act="answer-export"]`));
  const doc=JSON.parse(dl.buf.toString("utf8")), kids=doc.sections[0].children.map(c=>c.heading?"H "+c.text:(c.bullet?"• ":"")+(c.text!==undefined?c.text:c.children.map(x=>x.text).join("")));
  ok("Export to Word still makes the Word document, as before", dl.name==="snl-answer-2026-11-13.docx" && same(kids,["H Question", A.short.question, "Asked 13 Nov 2026 at 12:00", "H Answer", "Yes. The two companies file separate homeowners forms in Florida. [1][2]",
    "• Calloway Insurance Co: form CAL-HO3-MM (06 25), effective 1 Jan 2026. [1]", "• Calloway Home Co: form CAL-HO5-PC (03 25), effective 1 Oct 2025. [2]", "H Sources", "[1] Homeowners HO-3 policy form", "Calloway Insurance Co · FL · CALL-990000001 · pages 3-4",
    "“This form applies to dwellings insured under the middle market program.”", "[2] Homeowners HO-5 policy form", "Calloway Home Co · FL · CALL-990000002 · page 7", "Data from S&P Global Market Intelligence. Check figures against the source before you use them."]), kids);

  // ===== (b) a long answer with headings =====
  const HA=headingsAnswer(), tiHead=await t.ask(A.headings.question, HA);
  d=await t.pptx(tiHead); every("headings", d);
  const tl=titles(d), H=A.headings.sections;
  const cutHead=tl.find(x=>x.startsWith("Georgia and the Carolinas") && !x.includes("continued"));
  ok("headings: the long question gets its slide, then the answer before the first heading is titled Answer, then Answer (continued)", tl[1]==="Question" && tl[2]==="Answer" && tl[3]==="Answer (continued)" && tl[4]==="Florida", tl);
  ok("headings: each heading starts a slide and titles it, with (continued) after", tl.indexOf("Florida")>2 && tl[tl.indexOf("Florida")+1]==="Florida (continued)" && tl.includes("Tarrow Mutual Insurance Co for comparison"), tl);
  ok("headings: a heading too long for one line is cut cleanly with an ellipsis", !!cutHead && cutHead.endsWith("…") && cutHead.length<=65 && !/[\s,;:]…$/.test(cutHead), cutHead);
  const cutSlide=d.slides.find(s=>s.title===cutHead), firstPara=body(cutSlide)[0].paras[0];
  ok("headings: the full heading then opens that slide's body, in bold", firstPara.text===H[1].heading && firstPara.runs.every(r=>r.b), firstPara);
  ok("headings: slides in order: answer, Florida, Georgia, Tarrow, sources", tl.indexOf("Florida")<tl.indexOf(cutHead) && tl.indexOf(cutHead)<tl.indexOf("Tarrow Mutual Insurance Co for comparison") && tl[tl.length-1].startsWith("Sources"), tl);
  const headBody=bodyText(d, s=>!s.title.startsWith("Sources")).replace(/\n/g," ");
  const notHeads=HA.answer.filter(s=>!/^##/.test(s.text)).map(wordLine);
  const counts=notHeads.map(l=>countIn(headBody,l));
  ok("headings: every answer line appears exactly once across the slides", counts.every(c=>c===1), notHeads.map((l,i)=>[counts[i], l.slice(0,40)]).filter(x=>x[0]!==1));
  const paras=d.slides.slice(1).flatMap(s=>body(s).flatMap(x=>x.paras.map(q=>q.text)));
  ok("headings: each heading appears once, as a slide title or (when cut) in full as a paragraph", H.every(s=>tl.filter(x=>x===s.heading).length+paras.filter(x=>x===s.heading).length===1), H.map(s=>[tl.filter(x=>x===s.heading).length, paras.filter(x=>x===s.heading).length]));
  const longParts=d.slides.filter(s=>body(s).some(x=>x.paras.some(q=>/\(\d+\)|Paragraph 99/.test(q.text) && q.text.includes(A.headings.sentence.slice(0,30)))));
  ok("headings: a paragraph longer than a slide is split between words over two or more slides, nothing lost", longParts.length>=2 && countIn(headBody, wordLine(HA.answer.find(s=>s.text.startsWith("Paragraph 99"))))===1, longParts.map(s=>s.title));
  const splitAt=d.slides.findIndex(s=>s.title==="Florida (continued)");
  ok("headings: a paragraph that fits on a slide isn't split across two", d.slides.every(s=>body(s).every(x=>x.paras.every(q=>!/^Paragraph \d:|^Paragraph 1\d:/.test(q.text) || /[.\]]$/.test(q.text)))) && splitAt>0, splitAt);
  ok("headings: bullets under a heading stay bullets", d.slides.some(s=>s.title==="Florida" && body(s).some(x=>x.paras.some(q=>q.bullet && q.text.startsWith("HO-3:")))));
  fs.writeFileSync(OUTDIR+"/answerpptx-headings.pptx", d.buf);

  // ===== (c) a table of many rows =====
  const TA=tableAnswer(), tiRows=await t.ask("List Calloway Group's homeowners rate filings.", TA);
  d=await t.pptx(tiRows); every("rows", d);
  let tb=tables(d);
  ok("rows: answer, then the table over several slides titled with its title", titles(d)[1]==="Answer" && tb.length>=3 && tb[0].title===A.table.title && tb.slice(1).every(x=>x.title===A.table.title+" (continued)") && tb.every((x,k)=>x.i===2+k) && titles(d).length===2+tb.length, titles(d));
  ok("rows: the header row is repeated on every table slide, bold", tb.every(x=>same(x.t.table[0].map(c=>c.text), A.table.columns) && x.t.table[0].every(c=>c.b)));
  const gotRows=[].concat(...tb.map(x=>x.t.table.slice(1).map(r=>r.map(c=>c.text))));
  ok("rows: every row once, in order, with n/d for a blank", same(gotRows, TA.table.rows.map(r=>r.map(c=>c===""?"n/d":c))), gotRows.length);
  const al=tb[0].t.table[1].map(c=>c.algn);
  ok("rows: numbers right-aligned, text left", same(al,["l","l","l","r","r","l"]), al);
  ok("rows: table text at the profile's table size", tb.every(x=>x.t.table.every(r=>r.every(c=>c.sz===1100))));
  const noteSlides=d.slides.filter(s=>bodyText({slides:[{},s]}).includes(A.table.notes[0]));
  ok("rows: the table's notes under the last table slide only", noteSlides.length===1 && noteSlides[0]===d.slides[tb[tb.length-1].i] && bodyText({slides:[{},noteSlides[0]]}).includes(A.table.notes[1]), noteSlides.map(s=>s.title));
  const lastT=tb[tb.length-1].t, note=body(d.slides[tb[tb.length-1].i]).find(x=>!x.table);
  ok("rows: the notes sit below the table", note.box[1]>=lastT.box[1]+lastT.box[3], [note.box, lastT.box]);
  fs.writeFileSync(OUTDIR+"/answerpptx-rows.pptx", d.buf);

  // ===== (d) a table with many columns =====
  const WA=wideAnswer(), tiWide=await t.ask("Compare the Calloway companies' figures.", WA);
  d=await t.pptx(tiWide); every("wide", d);
  tb=tables(d);
  const spans=tb.map(x=>(x.title.match(/\(columns (\d+) to (\d+) of 11\)$/)||[]).slice(1).map(Number));
  ok("wide: too many columns to read: split over slides, each title says which columns", tb.length>=2 && spans.every(s=>s.length===2) && spans[0][0]===1 && spans[spans.length-1][1]===11 && spans.every((s,k)=>!k || s[0]===spans[k-1][1]+1), tb.map(x=>x.title));
  ok("wide: the columns shared out evenly: 1 to 6 of 11, then 7 to 11 of 11", same(spans,[[1,6],[7,11]]), spans);
  ok("wide: the first column repeats on every slide", tb.every(x=>x.t.table[0][0].text==="Company" && same(x.t.table.slice(1).map(r=>r[0].text), WA.table.rows.map(r=>r[0]))));
  const colsSeen=[].concat(...tb.map((x,k)=>x.t.table[0].slice(k?1:0).map(c=>c.text)));
  ok("wide: every column once (besides the repeated first), in order", same(colsSeen, WA.table.columns), colsSeen);
  const cellsSeen=WA.table.rows.map((r,ri)=>[].concat(...tb.map((x,k)=>x.t.table[ri+1].slice(k?1:0).map(c=>c.text))));
  ok("wide: every cell kept, n/d for a blank", same(cellsSeen, WA.table.rows.map(r=>r.map(c=>c===""?"n/d":c))), cellsSeen);
  ok("wide: never smaller than the smallest table size the profile uses (9pt)", tb.every(x=>x.t.table.every(r=>r.every(c=>c.sz>=900))));
  ok("wide: the notes after the last part only", bodyText({slides:[{},d.slides[tb[tb.length-1].i]]}).includes(WA.table.notes[0]) && tb.slice(0,-1).every(x=>!bodyText({slides:[{},d.slides[x.i]]}).includes(WA.table.notes[0])));
  fs.writeFileSync(OUTDIR+"/answerpptx-wide.pptx", d.buf);

  // ===== (e) limits that were hit, and sources with quotes =====
  const CA=capsAnswer(), tiCaps=await t.ask("Which filings changed wind deductibles?", CA);
  d=await t.pptx(tiCaps); every("caps", d);
  ok("caps: answer, limits reached, sources", same(titles(d),["Answer from Claude","Answer","Limits reached","Sources"]), titles(d));
  ok("caps: the limits in the Word export's words", bodyText(d, s=>s.title==="Limits reached")===A.caps.join("\n"), bodyText(d, s=>s.title==="Limits reached"));
  const S3=bodyText(d, s=>s.title==="Sources");
  ok("caps: every source with its number, title, details and quote", S3===["[1] Homeowners rate filing memorandum","Calloway Coastal Co · SC · CALL-990000011 · pages 12-14","“The indicated change reflects higher reinsurance costs and an updated catastrophe model.”",
    "[2] Wind deductible rule pages","Calloway Home Co · GA · CALL-990000012 · page 2","“A 2% wind deductible applies to dwellings within 1,000 feet of the coast.”","[3] Homeowners program manual","Tarrow Mutual Insurance Co · NC · TARR-990000013"].join("\n"), S3);
  const srcSlide=d.slides.find(s=>s.title==="Sources"), quoteRun=body(srcSlide).flatMap(x=>x.paras).find(q=>q.text.startsWith("“The indicated"));
  ok("caps: source titles bold, quotes in italics, details indented under the title", body(srcSlide).flatMap(x=>x.paras).filter(q=>q.text.startsWith("[")).every(q=>q.runs.every(r=>r.b)) && quoteRun.runs.every(r=>r.i) && body(srcSlide).some(x=>x.box[0]>0.8));
  // many sources page on to further slides
  const many={...copy(CA), caps:[], sources:Array.from({length:14},(_,i)=>({...copy(A.sourcesWithQuotes[i%2]), n:i+1, title:"Source document "+(i+1)}))};
  const tiMany=await t.ask("And all the filings?", many);
  d=await t.pptx(tiMany); every("many sources", d);
  const srcTitles=titles(d).filter(x=>x.startsWith("Sources"));
  const allSrc=bodyText(d, s=>s.title.startsWith("Sources"));
  ok("many sources: paged to fit, Sources then Sources (continued), each source once and kept together", srcTitles.length>=2 && srcTitles[0]==="Sources" && srcTitles.slice(1).every(x=>x==="Sources (continued)") && many.sources.every(s=>countIn(allSrc,"["+s.n+"] Source document "+s.n+"\n")===1 || allSrc.endsWith("["+s.n+"] Source document "+s.n)), srcTitles);
  ok("many sources: a source's title, details and quote stay on one slide", d.slides.filter(s=>s.title.startsWith("Sources")).every(s=>{ const ps=body(s).flatMap(x=>x.paras).map(q=>q.text); return ps[0].startsWith("[") && !/^\[/.test(ps[ps.length-1]) || ps.length===1; }));

  // ===== (f) a very long question =====
  const tiLong=await t.ask(A.longQuestion, shortAnswer());
  d=await t.pptx(tiLong); every("long question", d);
  const sub=d.slides[0].subtitle;
  ok("long question: the cover cuts it cleanly with an ellipsis, then says when it was asked", sub.endsWith("… | Asked 13 Nov 2026") && A.longQuestion.startsWith(sub.split("…")[0]) && sub.length<A.longQuestion.length && !/[\s,;:]…/.test(sub), sub);
  ok("long question: a question slide follows the cover with the whole question", same(titles(d),["Answer from Claude","Question","Answer","Sources"]) && bodyText(d, s=>s.title==="Question")===A.longQuestion, titles(d));
  fs.writeFileSync(OUTDIR+"/answerpptx-longq.pptx", d.buf);

  // ===== hostile text =====
  const XA=hostileAnswer(), tiX=await t.ask("Hostile <b>question</b> & \"quotes\"", XA);
  d=await t.pptx(tiX); every("hostile", d);
  const all=d.slides.map(s=>[s.title, s.subtitle||"", ...s.shapes.flatMap(x=>x.table?x.table.flat().map(c=>c.text):x.paras.map(q=>q.text))].join("\n")).join("\n");
  ok("hostile: the XML stays well formed and the text is kept as text", d.slides.every(s=>!s.bad) && countIn(all, EVIL)>=8 && all.includes("Bold & <b>safe</b>") && all.includes("Calloway <i>Co</i>") && d.slides[0].subtitle.startsWith("Hostile <b>question</b> & \"quotes\""), all.slice(0,400));
  ok("hostile: a table cell starting with = is plain text", all.includes("=1+2"));
  ok("hostile: bold kept around the escaped text", body(d.slides[1])[0].paras[0].runs[0].b && body(d.slides[1])[0].paras[0].runs[0].t==="Bold & <b>safe</b>");
  ok("hostile: nothing ran in the page", await p.evaluate(()=>window.__xss===undefined));

  // ----- nothing stored, and the panel at 1440 -----
  ok("panel at 1440: the three buttons fit without sideways scroll", await t.noScroll());
  await p.$eval(`#turn-${tiShort} .ansacts`,e=>e.scrollIntoView({block:"center"}));
  await p.screenshot({path:OUTDIR+"/answerpptx-1440.png"});
  ok("no em dashes in the panel", !(await p.evaluate(()=>document.getElementById("askPanel").innerText)).includes("—"));
  await t.ctx.close();

  // ===== your own template is used when you have one =====
  t=await open(1440, {ownTemplates:{u1:{text:"PK own"}}}); p=t.p;
  await p.evaluate(a=>{ __mock.storage.buckets["snl-template"]["u1/template.pptx"].bytes=a; }, [...STANDIN]);
  let ti=await t.ask(A.short.question, shortAnswer());
  d=await t.pptx(ti); every("own template", d);
  const st=await p.evaluate(()=>__mock.storage.calls.map(c=>c.op+(c.path?":"+c.path:"")));
  ok("own template: your own template is downloaded and built on, not the built-in one", st.includes("download:u1/template.pptx") && t.loads.builtin===0 && d.layouts===5, [st, t.loads.builtin, d.layouts]);
  ok("own template: the same slides", same(titles(d),["Answer from Claude","Answer","Sources"]));
  await t.ctx.close();

  // ===== failure states =====
  t=await open(); p=t.p; t.failLib.jszip=true;
  ti=await t.ask(A.short.question, shortAnswer());
  await p.click(`#turn-${ti} [data-act="answer-pptx"]`); await p.waitForTimeout(600);
  ok("the zip library doesn't load: the profile's message, pointing to Export to Word", (await t.txt("#toastRoot"))==="Couldn't load the slide builder. Check your connection and try again."+FALLBACK, await t.txt("#toastRoot"));
  t.failLib.jszip=false; dl=await t.download(()=>p.click(`#turn-${ti} [data-act="answer-pptx"]`));
  ok("…and the next click tries again and works", dl.name==="snl-answer-2026-11-13.pptx" && t.loads.jszip===2);
  await t.ctx.close();

  t=await open(); p=t.p; t.failLib.builtin=true;
  ti=await t.ask(A.short.question, shortAnswer());
  await p.click(`#turn-${ti} [data-act="answer-pptx"]`); await p.waitForTimeout(600);
  ok("the template can't be loaded: the profile's message, pointing to Export to Word", (await t.txt("#toastRoot"))==="The built-in plain template couldn't be loaded. Check your connection and try again, or upload a template to build on."+FALLBACK, await t.txt("#toastRoot"));
  ok("…and no file is made", (await p.evaluate(()=>__blobs)).filter(x=>x.type===PPTX).length===0);
  await t.ctx.close();

  t=await open(1440, {ownTemplates:{u1:{text:"PK not a real template"}}}); p=t.p;
  ti=await t.ask(A.short.question, shortAnswer());
  await p.click(`#turn-${ti} [data-act="answer-pptx"]`); await p.waitForTimeout(800);
  ok("a template that isn't usable: the builder's own words, pointing to Export to Word", (await t.txt("#toastRoot"))==="Couldn't build the PowerPoint file. This file isn't a PowerPoint file. Choose your template saved as a .pptx file."+FALLBACK, await t.txt("#toastRoot"));
  await t.ctx.close();

  t=await open(); p=t.p;
  ti=await t.ask(A.short.question, shortAnswer());
  await p.evaluate(()=>{ __mock.storage.netFail=true; });
  await p.click(`#turn-${ti} [data-act="answer-pptx"]`); await p.waitForTimeout(600);
  ok("storage out of reach: the profile's message, pointing to Export to Word", (await t.txt("#toastRoot"))==="Couldn't reach storage to get the template. Check your connection and try again."+FALLBACK, await t.txt("#toastRoot"));
  await t.ctx.close();

  // ===== phone: 390px =====
  t=await open(390); p=t.p;
  ti=await t.ask(A.short.question, copy(capsAnswer()));
  await p.$eval(`#turn-${ti} .ansacts`,e=>e.scrollIntoView({block:"center"}));
  ok("phone: the three buttons show inside the sheet, with no sideways scroll", await t.noScroll() && await p.evaluate(()=>[...document.querySelectorAll(".ansacts button")].every(x=>{ const r=x.getBoundingClientRect(); return r.width>0 && r.left>=0 && r.right<=innerWidth; })));
  await p.screenshot({path:OUTDIR+"/answerpptx-390.png"});
  d=await t.pptx(ti); every("phone", d);
  ok("phone: the export works there too", same(titles(d),["Answer from Claude","Answer","Limits reached","Sources"]));
  await t.ctx.close();

  ok("no page errors", errs.length===0, errs);
  console.log(`${pass} passed, ${fail} failed`); await b.close(); process.exit(fail?1:0);
})().catch(e=>{ console.error(e); process.exit(1); });
