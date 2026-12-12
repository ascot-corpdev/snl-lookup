// Sign-in hardening, the Worker's part (worker/index.js): /auth/session answers only a POST from the Worker's own
// origin, so another site's page can't ask for a session in a signed-in person's name; config.js is only ever the
// Worker's own (web/.assetsignore keeps the repository's copy out of the uploaded files, and routes are matched on the
// decoded path); paths that don't decode, or hold a control character or a backslash, are refused. Every other route
// keeps its behaviour. Under Node with stand-ins; every name, address and key is made up.
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createWorker } from "../../worker/index.js";

const here = dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const ok = (name, cond, detail) => { if (cond) pass++; else { fail++; console.log("FAIL " + name, JSON.stringify(detail)); } };

const TEAM = "team.example.cloudflareaccess.com", AUD = "aud-calloway-0001", NOW = Date.parse("2026-11-13T12:00:00Z"), SITE = "https://snl-lookup.calloway.workers.dev";
const b64u = (b) => Buffer.from(typeof b === "string" ? b : new Uint8Array(b)).toString("base64url");
const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
async function token() {
  const s = Math.floor(NOW / 1000);
  const head = b64u(JSON.stringify({ alg: "RS256", kid: "kid-1", typ: "JWT" })) + "." + b64u(JSON.stringify({ aud: [AUD], email: "jane.doe@example.test", exp: s + 3600, iat: s, nbf: s, iss: `https://${TEAM}`, sub: "made-up-sub" }));
  return head + "." + b64u(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(head)));
}
const calls = [], assetCalls = [];
const SB = "https://a.supabase.co";
async function fakeFetch(input, init = {}) {
  const r = input instanceof Request ? input : new Request(String(input), init);
  calls.push(r.url);
  if (r.url === `https://${TEAM}/cdn-cgi/access/certs`) { const j = await crypto.subtle.exportKey("jwk", pair.publicKey); return Response.json({ keys: [{ kid: "kid-1", kty: "RSA", alg: "RS256", use: "sig", e: j.e, n: j.n }] }); }
  if (r.url === `${SB}/functions/v1/snl-signin`) return Response.json({ accessToken: "access-made-up", expiresAt: 1, expiresIn: 3600, profile: { id: "u1", email: "jane.doe@example.test", username: "jane.doe", displayName: "Jane Doe", role: "reader" } });
  throw new Error("unexpected fetch " + r.url);
}
const ASSETS = { async fetch(req) { assetCalls.push(new URL(req.url).pathname); return new Response("uploaded file", { headers: { "content-type": "text/plain" } }); } };
const ENV = { TEAM_DOMAIN: TEAM, POLICY_AUD: AUD, SUPABASE_URL: SB, SUPABASE_PUBLISHABLE_KEY: "sb_publishable_made_up", ORG_NAME: "Calloway Group", ASSETS };
const worker = createWorker({ fetch: fakeFetch, now: () => NOW });
const good = await token();
const go = async (path, { method = "GET", headers = {}, tok = good, base = SITE } = {}) => {
  const h = { ...headers }; if (tok) h["Cf-Access-Jwt-Assertion"] = tok;
  const res = await worker.fetch(new Request(base + path, { method, headers: h, body: method === "POST" ? '{"action":"session"}' : undefined }), ENV);
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, text, json, h: (k) => res.headers.get(k) };
};
const fnCalls = () => calls.filter((u) => u.includes("/functions/")).length;
const run = (src) => { const w = {}; new Function("window", src)(w); return w.SNL_CONFIG; };

// ---- /auth/session: the Worker's own origin only
{
  const same = await go("/auth/session", { method: "POST", headers: { Origin: SITE } });
  ok("the page's own POST (Origin is the Worker's own origin) gets its session", same.status === 200 && same.json?.accessToken === "access-made-up" && fnCalls() === 1);
  for (const [label, headers] of [
    ["a cross-site POST (another site's page)", { Origin: "https://evil.example.test" }],
    ["a POST from a look-alike host", { Origin: "https://snl-lookup.calloway.workers.dev.example.test" }],
    ["a POST from the GitHub Pages copy's address", { Origin: "https://calloway.github.io" }],
    ["a POST with Origin null (a sandboxed frame, a file, a redirect)", { Origin: "null" }],
    ["a POST from http:// on the same host", { Origin: "http://snl-lookup.calloway.workers.dev" }],
    ["a POST from the same host on another port", { Origin: SITE + ":8443" }],
    ["a POST with no Origin at all, whatever Sec-Fetch-Site and Referer say", { "Sec-Fetch-Site": "same-origin", Referer: SITE + "/" }],
  ]) {
    const before = fnCalls();
    const r = await go("/auth/session", { method: "POST", headers });
    ok(`${label}: refused 403 before the function is called`, r.status === 403 && r.json?.error === "origin" && /only given to this site's own page/.test(r.json?.message) && fnCalls() === before && !r.text.includes("access-made-up"), r.json);
  }
  ok("the refusal is plain English with no dash, never cached", (await go("/auth/session", { method: "POST" })).json.message === "Sessions are only given to this site's own page. Open the site's address and sign in there." && (await go("/auth/session", { method: "POST" })).h("cache-control") === "no-store");
  const noSign = await go("/auth/session", { method: "POST", headers: { Origin: SITE }, tok: null });
  ok("the right origin without a Cloudflare sign-in is still refused as before", noSign.status === 403 && noSign.json?.error === "signin");
  ok("GET /auth/session is still 405 (the method is checked first)", (await go("/auth/session", { headers: { Origin: SITE } })).status === 405);
  const enc = await go("/auth/%73ession", { method: "POST", headers: { Origin: "https://evil.example.test" } });
  ok("an encoded spelling of /auth/session is the same route, with the same origin check", enc.status === 403 && enc.json?.error === "origin");
}

// ---- the page asks for its session with a same-origin POST, so browsers send Origin
{
  const html = readFileSync(join(here, "../../web/index.html"), "utf8");
  const m = html.match(/fetch\("\/auth\/session", \{([^}]*)\}/);
  ok("the page calls /auth/session on its own origin (a relative address), with POST", !!m && /method:"POST"/.test(m[1]) && /credentials:"same-origin"/.test(m[1]) && !/mode:"no-cors"/.test(m[1]), m && m[1]);
  ok("the page calls no other /auth/ route with fetch", [...html.matchAll(/fetch\(["'`]\/auth\/([a-z]+)/g)].map((x) => x[1]).join() === "session");
}

// ---- the other /auth/ routes keep their behaviour
{
  const out = await go("/auth/signout", { headers: { Origin: "https://evil.example.test" } });
  ok("/auth/signout still sends the browser to Access's logout, with or without Origin (a plain link sends none)", out.status === 302 && out.h("location") === "/cdn-cgi/access/logout" && (await go("/auth/signout")).status === 302);
  ok("any other /auth/ address is still 404, never a file", (await go("/auth/other")).status === 404 && assetCalls.length === 0);
}

// ---- config.js: never an uploaded file
{
  const ignore = readFileSync(join(here, "../../web/.assetsignore"), "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  ok("web/.assetsignore keeps config.js out of the Worker's uploaded files", ignore.includes("config.js"));
  const web = readdirSync(join(here, "../../web"));
  ok("nothing else under web/ must stay unserved: the rest are the page, its scripts and its template", web.filter((f) => !ignore.includes(f)).sort().join() === "deck.js,index.html,profile-slides.js,template-builtin.pptx", web);
  const want = run((await go("/config.js")).text);
  ok("(/config.js is the Worker's own)", want?.signOn === "cloudflare" && assetCalls.length === 0);
  for (const p of ["/%63onfig.js", "/config%2Ejs", "/CONFIG.JS", "/%43onfig.JS", "/Config.js"]) {
    assetCalls.length = 0;
    const r = await go(p);
    ok(`${p}: the Worker's own config.js, never an uploaded file`, r.status === 200 && JSON.stringify(run(r.text)) === JSON.stringify(want) && assetCalls.length === 0, { status: r.status, text: r.text.slice(0, 80) });
  }
  for (const p of ["/x/config.js", "/%2fconfig.js", "/web/config.js", "/config.js%00", "/.%2fconfig.js", "/auth/config.js", "/%5cconfig.js"]) {
    assetCalls.length = 0;
    const r = await go(p);
    ok(`${p}: refused, never an uploaded file`, r.status >= 400 && r.status < 500 && assetCalls.length === 0 && !r.text.includes("SNL_CONFIG") && !r.text.includes("uploaded file"), { status: r.status, text: r.text.slice(0, 80) });
  }
}

// ---- paths that don't decode, or hold a control character or a backslash
for (const p of ["/%E0%A4%A.html", "/%", "/index%0a.html", "/a%5Cb", "/%7f", "/index.html%09"]) {
  assetCalls.length = 0;
  const r = await go(p);
  ok(`${p}: refused 400, nothing served`, r.status === 400 && r.json?.error === "bad_path" && assetCalls.length === 0, { status: r.status, text: r.text.slice(0, 80) });
}

// ---- every other route as before
{
  assetCalls.length = 0;
  const home = await go("/");
  ok("the front door is still served from the files, with its headers", home.status === 200 && JSON.stringify(assetCalls) === '["/"]' && home.h("cache-control") === "private, no-cache" && home.h("x-frame-options") === "DENY");
  assetCalls.length = 0;
  const enc = await go("/index%2Ehtml");
  ok("an ordinary encoded path is still passed to the files as it came", enc.status === 200 && assetCalls.length === 1);
  const cfg = run((await go("/config.js")).text);
  const withLink = await worker.fetch(new Request(SITE + "/config.js", { headers: { "Cf-Access-Jwt-Assertion": good } }), { ...ENV, DEAL_DESK_URL: "https://tracker.example.test/deals" });
  ok("the deal tracker link and the company name still come through config.js", run(await withLink.text()).dealDeskUrl === "https://tracker.example.test/deals" && cfg.orgName === "Calloway Group");
  const bare = await go("/%63onfig.js", { tok: null });
  ok("without a sign-in, an encoded config.js is refused like everything else", bare.status === 403 && !bare.text.includes("SNL_CONFIG"));
}

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
