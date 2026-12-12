// scripts/logins.mjs after sign-in hardening: `moves` says how many logins are under an address no mailbox receives
// and lists, by username only, those still under a person's own email address; retire-passwords never removes a
// login Cloudflare sign-on made (they also sit at USERNAME_DOMAIN, under cf-... addresses); link refuses an address
// whose person already has a sign-on login of their own. Against a stand-in for Supabase on this machine only; every
// name and address is made up.
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, "../../scripts/logins.mjs");
let pass = 0, fail = 0;
const ok = (name, cond, detail) => { if (cond) pass++; else { fail++; console.log("FAIL " + name, JSON.stringify(detail)); } };

const cf = (address, domain = "snl-lookup.local") => `cf-${createHash("sha256").update(address).digest("hex").slice(0, 56)}@${domain}`;
const MARK = (address) => ({ provider: "email", snl_signon: "cloudflare", snl_email: address, snl_signon_first: "2026-11-13T12:00:00.000Z" });
const users = new Map(), profiles = new Map(), log = [];
const addUser = (n, email, username, role, meta = { provider: "email" }) => { const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`; users.set(id, { id, email, password: "known-" + id, app_metadata: meta }); if (username) profiles.set(id, { id, username, display_name: username, role, created_at: "2026-11-13T12:00:00Z" }); return id; };
let ID = {};
function reset() {
  users.clear(); profiles.clear(); log.length = 0;
  ID = {
    cd1: addUser(1, "corpdev1@snl-lookup.local", "corpdev1", "corpdev"),
    moved: addUser(2, cf("ada@example.test"), "ada", "reader", MARK("ada@example.test")),
    moved2: addUser(3, cf("ben@example.test"), "ben", "corpdev", MARK("ben@example.test")),
    old: addUser(4, "cleo.old@example.test", "cleo.old", "reader"),
    half: addUser(5, "dev.half@example.test", "dev.half", "reader", MARK("dev.half@example.test")),
    noProfile: addUser(6, "eve.new@example.test", null, null),
    stray: addUser(7, cf("stray@example.test"), null, null),   // a cf address without the mark: not sign-on's
  };
}
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    const url = new URL(req.url, "http://x"), body = raw ? JSON.parse(raw) : null;
    log.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body });
    const send = (status, doc) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(doc)); };
    const view = (u) => ({ id: u.id, email: u.email, aud: "authenticated", role: "authenticated", app_metadata: u.app_metadata, user_metadata: {}, created_at: "2026-11-13T12:00:00Z" });
    if (url.pathname === "/auth/v1/admin/users" && req.method === "GET") {
      const page = +url.searchParams.get("page") || 1, per = +url.searchParams.get("per_page") || 50;
      return send(200, { users: [...users.values()].slice((page - 1) * per, page * per).map(view), aud: "authenticated" });
    }
    const one = url.pathname.match(/^\/auth\/v1\/admin\/users\/([0-9a-f-]+)$/);
    if (one && req.method === "GET") return users.has(one[1]) ? send(200, view(users.get(one[1]))) : send(404, { msg: "User not found" });
    if (one && req.method === "PUT") {
      const u = users.get(one[1]);
      if (body.email && [...users.values()].some((x) => x.email === body.email && x.id !== u.id)) return send(422, { code: "email_exists", error_code: "email_exists", msg: "A user with this email address has already been registered" });
      if (body.email) u.email = body.email;
      if (body.password) u.password = body.password;
      if (body.app_metadata) u.app_metadata = { ...u.app_metadata, ...body.app_metadata };
      return send(200, view(u));
    }
    if (one && req.method === "DELETE") { users.delete(one[1]); profiles.delete(one[1]); return send(200, {}); }
    if (url.pathname === "/rest/v1/profiles" && req.method === "GET") {
      const want = (url.searchParams.get("username") || "").replace(/^eq\./, ""), wantId = (url.searchParams.get("id") || "").replace(/^eq\./, "");
      const rows = [...profiles.values()].filter((p) => (!want || p.username === want) && (!wantId || p.id === wantId));
      const single = (req.headers.accept || "").includes("vnd.pgrst.object");
      return single ? (rows.length ? send(200, rows[0]) : send(406, { code: "PGRST116", details: "0 rows", message: "no rows" })) : send(200, rows);
    }
    send(404, { message: "no stand-in for " + req.method + " " + url.pathname });
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const run = (args, extra = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, [script, ...args], { env: { PATH: process.env.PATH, SUPABASE_URL: base, SUPABASE_SECRET_KEY: "test-secret-key", ...extra } });
  let out = "";
  child.stdout.on("data", (d) => { out += d; }); child.stderr.on("data", (d) => { out += d; });
  child.on("close", (status) => resolve({ status, out }));
});
const writes = () => log.filter((l) => l.method !== "GET").length;

// ---- usage
reset();
const usage = await run([]);
ok("the usage line names the moves command", usage.status === 0 && /\| moves/.test(usage.out), usage.out);

// ---- moves
{
  const r = await run(["moves"]);
  ok("moves: how many logins are under an address no mailbox receives (marked cf logins only)", r.status === 0 && /^2 logins are under an address no mailbox receives \(made or moved by Cloudflare sign-on\)\./m.test(r.out), r.out);
  ok("moves: how many still sign in under their own email address, and that each moves at the next sign-in", /3 logins still sign in under their own email address\. Each moves at that person's next sign-in through Cloudflare; ask them to open the site:/.test(r.out), r.out);
  ok("moves: lists their usernames and roles (a login with no profile yet says so)", ["cleo.old", "dev.half", "(no profile yet)"].every((u) => r.out.includes(u)) && !/\bada\b|\bben\b|corpdev1/.test(r.out), r.out);
  ok("moves: never prints an address, real or cf", !/@/.test(r.out) && !/cf-[0-9a-f]{8}/.test(r.out), r.out);
  ok("moves: changes nothing and reads only Supabase's own addresses", writes() === 0 && log.every((l) => l.path.startsWith("/auth/v1/") || l.path.startsWith("/rest/v1/")));
  users.get(ID.old).email = cf("cleo.old@example.test"); users.get(ID.old).app_metadata = MARK("cleo.old@example.test");
  users.get(ID.half).email = cf("dev.half@example.test");
  users.delete(ID.noProfile);
  const done_ = await run(["moves"]);
  ok("moves: once everyone has moved, it says the move is complete", done_.status === 0 && /^4 logins are under an address no mailbox receives/m.test(done_.out) && /No login still signs in under its own email address\. The move is complete\./.test(done_.out), done_.out);
  const one = await run(["moves"], { USERNAME_DOMAIN: "logins.example.test" });
  ok("moves: follows USERNAME_DOMAIN (logins at another domain aren't counted as moved)", one.status === 0 && /^0 logins are under/m.test(one.out), one.out);
}

// ---- retire-passwords keeps the sign-on logins
{
  reset();
  const dry = await run(["retire-passwords"]);
  ok("retire-passwords: a sign-on login under a cf address is not listed for removal", dry.status === 0 && /corpdev1/.test(dry.out) && !/\bada\b|\bben\b/.test(dry.out.split("keep everything")[0]) && /2 logins made by Cloudflare sign-on keep everything too/.test(dry.out), dry.out);
  const done_ = await run(["retire-passwords", "--apply"]);
  ok("retire-passwords --apply: the username login is removed, the sign-on logins are kept with their profiles", done_.status === 0 && !users.has(ID.cd1) && users.has(ID.moved) && users.has(ID.moved2) && profiles.get(ID.moved)?.username === "ada", done_.out);
  ok("retire-passwords --apply: the sign-on logins get a new password nobody is shown, as every kept login does", [ID.moved, ID.moved2, ID.old].every((id) => users.get(id).password !== "known-" + id && users.get(id).password.length >= 60 && !done_.out.includes(users.get(id).password)));
  ok("retire-passwords --apply: a cf address without the mark is not sign-on's, so it is treated as a made-up login", !users.has(ID.stray));
}

// ---- link refuses when the person already has a sign-on login
{
  reset();
  const before = writes();
  const r = await run(["link", "corpdev1", "Ada@Example.test"]);
  ok("link: an address whose person already has a sign-on login of their own is refused, naming that login, nothing changed", r.status === 1 && /already signs in through Cloudflare with a login of their own \(ada\)\. Nothing changed\./.test(r.out) && writes() === before && users.get(ID.cd1).email === "corpdev1@snl-lookup.local", r.out);
  const ok2 = await run(["link", "corpdev1", " Fay@Example.test "]);
  const put = log.filter((l) => l.method === "PUT").at(-1);
  ok("link: the login goes straight to the person's cf address, confirmed, with the mark, in one admin update", ok2.status === 0 && users.get(ID.cd1).email === cf("fay@example.test") && put?.path === `/auth/v1/admin/users/${ID.cd1}` && JSON.stringify(Object.keys(put.body).sort()) === '["app_metadata","email","email_confirm"]' && put.body.email_confirm === true && put.body.app_metadata.snl_signon === "cloudflare" && put.body.app_metadata.snl_email === "fay@example.test" && !Number.isNaN(Date.parse(put.body.app_metadata.snl_signon_first)), { out: ok2.out, put });
  ok("link: the real address is never written as a sign-in address, and no email-sending address is called", !log.some((l) => JSON.stringify(l.body ?? {}).includes('"email":"fay@example.test"')) && !log.some((l) => /otp|recover|invite|magiclink|generate_link/.test(l.path)));
  ok("link: same id, same profile (username and role kept)", profiles.get(ID.cd1)?.username === "corpdev1" && profiles.get(ID.cd1)?.role === "corpdev");
  ok("link: says it now signs in through Cloudflare only", /signs in through Cloudflare only/.test(ok2.out) && !/can still sign in to the GitHub Pages copy/.test(ok2.out), ok2.out);
  const again = await run(["link", "corpdev1", "fay@example.test"]), n = writes();
  ok("link: again to the same address changes nothing", again.status === 0 && /already linked to fay@example\.test/.test(again.out) && writes() === n, again.out);
  const other = await run(["link", "corpdev1", "gus@example.test"]);
  ok("link: a login already given to one address is never moved to another", other.status === 1 && /already signs in through Cloudflare with another address/.test(other.out) && users.get(ID.cd1).email === cf("fay@example.test") && writes() === n, other.out);
  const old = await run(["link", "dev.half", "cleo.old@example.test"]);
  ok("link: an address still held by an older login under the real address is refused, nothing changed", old.status === 1 && /Another login already has cleo\.old@example\.test/.test(old.out) && writes() === n, old.out);
  const mv = await run(["moves"]);
  ok("moves: a linked login counts as under an address no mailbox receives", /^3 logins are under an address no mailbox receives/m.test(mv.out) && !mv.out.includes("corpdev1"), mv.out);
  const lst = await run(["list"]);
  ok("list still shows the linked login by its username", lst.status === 0 && lst.out.includes("corpdev1"));
  const dry = await run(["retire-passwords"]);
  ok("retire-passwords keeps the linked login (it is a sign-on login now)", /3 logins made by Cloudflare sign-on keep everything too/.test(dry.out) && !/corpdev1/.test(dry.out.split("keep everything")[0]), dry.out);
  const rm = await run(["remove", "corpdev1"]);
  ok("remove still removes a linked login by its username", rm.status === 0 && !users.has(ID.cd1), rm.out);
}

server.close();
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
