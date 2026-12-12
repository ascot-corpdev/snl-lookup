// Sign-in hardening (supabase/functions/_shared/access.ts and snl-signin): logins sign-on makes sit under a
// cf-<hash>@USERNAME_DOMAIN address no mailbox receives, with the real address only in app_metadata; logins made
// before sit under the person's real address and are moved in place (same id) at their next sign-in; a failed move
// never refuses the sign-in and is finished next time; a login sign-on didn't make is never taken over; non-ASCII
// addresses are refused; two first sign-ins at once agree; Corp Dev sees counts of the move. Then the real store's
// admin calls, against a stand-in for Supabase Auth and the database (no live call). Every name, address and key is
// made up.
(globalThis as any).__SNL_TEST__ = true;
const fn = await import(new URL("../../supabase/functions/snl-signin/index.ts", import.meta.url).href);
import { adminEmails, atUsernameDomain, cfAddress, isCfAddress, KeyStore, loginCounts, MSG, roleFor, signIn, supabaseSigninStore, usernameDomain } from "../../supabase/functions/_shared/access.ts";
import type { SigninLog, SigninRow } from "../../supabase/functions/_shared/signins.ts";
import { accessTeam, checks, corpdev, env, fakeClock, nobody, reader } from "./helpers/fakes.ts";
import { memorySignin } from "./helpers/fakes.ts";

const { ok, done } = checks();
const said: string[] = [];
const quietly = async <T>(work: () => Promise<T>): Promise<T> => { const keep = console.error; console.error = (...a: unknown[]) => { said.push(a.map(String).join(" ")); }; try { return await work(); } finally { console.error = keep; } };

const kit = await accessTeam();
const clock = fakeClock();
const ENV: Record<string, string> = { CF_ACCESS_TEAM_DOMAIN: kit.team, CF_ACCESS_AUD: kit.aud, SNL_ADMIN_EMAILS: "Owner@Example.test" };
const E = (o: Record<string, string> = {}) => env({ ...ENV, ...o });
const keys = () => new KeyStore(kit.fetch, () => clock.now);
const used = new Set<string>();   // every address a token was issued for
const tokenFor = (email: string) => { used.add(email.trim().toLowerCase()); return kit.token({ claims: { email } }); };
type Store = ReturnType<typeof memorySignin>;
/** Every sign-in address any store below was asked to create a user at or move a user to, for the invariant. */
const made: { email: string; how: "create" | "move" }[] = [];
/** A memory store whose mint records the address it minted for. */
function store(): Store & { mintedFor: string[] } {
  const s = memorySignin(clock) as Store & { mintedFor: string[] };
  s.mintedFor = [];
  const mint = s.mint.bind(s), create = s.createUser.bind(s), move = s.moveUser.bind(s);
  s.mint = async (email: string) => { const m = await mint(email); s.mintedFor.push(email); return m; };
  s.createUser = async (email: string, meta: Record<string, unknown>) => { made.push({ email, how: "create" }); return await create(email, meta); };
  s.moveUser = async (id: string, email: string, meta: Record<string, unknown>) => { made.push({ email, how: "move" }); return await move(id, email, meta); };
  return s;
}
const as = async (s: Store, email: string, o: Record<string, string> = {}) => await quietly(async () => signIn(await tokenFor(email), { env: E(o), store: s, keys: keys(), now: clock.now }));
const snapshot = (s: Store) => JSON.stringify({ users: [...s.users.values()], profiles: [...s.profiles.values()], minted: s.minted.length });
const writes = (s: Store) => s.log.filter((l) => l !== "mint");

// ---------- the address no mailbox receives ----------
{
  const a = await cfAddress("jane@example.test", E()), b = await cfAddress(" JANE@Example.TEST ", E()), c = await cfAddress("jane@example.test", E({ USERNAME_DOMAIN: " Logins.Example.test " }));
  ok("cf address: cf-<first 56 hex digits of the SHA-256 of the lower-cased address>@snl-lookup.local by default", /^cf-[0-9a-f]{56}@snl-lookup\.local$/.test(a) && a === b && a.split("@")[0].length <= 64, a);
  const hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("jane@example.test")))].map((x) => x.toString(16).padStart(2, "0")).join("");
  ok("cf address: exactly the first 56 hex digits of that hash", a === `cf-${hex.slice(0, 56)}@snl-lookup.local`);
  ok("cf address: USERNAME_DOMAIN, trimmed and lower-cased, when it is set", c === a.replace("snl-lookup.local", "logins.example.test") && usernameDomain(E()) === "snl-lookup.local" && usernameDomain(E({ USERNAME_DOMAIN: "  " })) === "snl-lookup.local");
  ok("a cf address is told from a username login's address and from a real one", isCfAddress(a, E()) && !isCfAddress("corpdev1@snl-lookup.local", E()) && !isCfAddress(a, E({ USERNAME_DOMAIN: "logins.example.test" })) && atUsernameDomain("corpdev1@snl-lookup.local", E()) && !atUsernameDomain("jane@example.test", E()));
}

// ---------- non-ASCII addresses ----------
{
  const cyr = "jane@exampl" + String.fromCharCode(0x435) + ".test";   // a Cyrillic letter that looks like e
  ok("an admin list entry with a non-ASCII character is dropped, so it never matches", adminEmails(`${cyr}, owner@example.test`).size === 1 && roleFor("jane@example.test", E({ SNL_ADMIN_EMAILS: cyr })) === "reader" && roleFor(cyr, E({ SNL_ADMIN_EMAILS: cyr })) === "reader");
  ok("a dropped entry leaves the others working", roleFor("owner@example.test", E({ SNL_ADMIN_EMAILS: `${cyr},Owner@example.test` })) === "corpdev");
  for (const bad of [cyr, "J" + String.fromCharCode(0xe9) + "r" + String.fromCharCode(0xf4) + "me@example.test", "jane@example.test" + String.fromCharCode(0x200b)]) {
    const s = store(); const before = snapshot(s);
    const r = await as(s, bad, { SNL_ADMIN_EMAILS: bad });
    ok(`a token address with a non-ASCII character (${JSON.stringify(bad)}) is refused 403 bad_address, plainly, before anything is looked up`, r.status === 403 && r.body.error === "bad_address" && r.body.message === MSG.nonAscii && snapshot(s) === before && s.log.length === 0, r);
  }
  ok("the refusal message is plain English with no dash", /^Your Cloudflare sign-in's email address has characters this site doesn't accept/.test(MSG.nonAscii) && ![MSG.nonAscii, MSG.notOurs, MSG.usernameLogin].join(" ").includes(String.fromCharCode(0x2014)));
}

// ---------- a new login ----------
{
  const s = store();
  const r = await as(s, "Jane.Doe@Example.test");
  const cf = await cfAddress("jane.doe@example.test", E());
  const u = s.byEmail(cf)!;
  ok("a new login is made under the cf address, never the person's own", r.status === 200 && !!u && !s.byEmail("jane.doe@example.test") && s.users.size === 1, [...s.users.values()]);
  ok("its app_metadata holds the mark and the real address, and when", u.meta.snl_signon === "cloudflare" && u.meta.snl_email === "jane.doe@example.test" && u.meta.snl_signon_first === new Date(clock.now).toISOString(), u.meta);
  ok("the session is minted for the cf address", JSON.stringify(s.mintedFor) === JSON.stringify([cf]));
  ok("the answer's profile keeps the real address, a username and name from it", JSON.stringify((r.body as any).profile) === JSON.stringify({ id: u.id, email: "jane.doe@example.test", username: "jane.doe", displayName: "Jane Doe", role: "reader" }), r.body);
  ok("the sign-in record and notices get the real address from the token", r.who?.email === "jane.doe@example.test");
  const again = await as(s, "jane.doe@example.test");
  ok("the next sign-in finds the same login by its cf address: nothing new is made or written", again.status === 200 && (again.body as any).profile.id === u.id && s.users.size === 1 && writes(s).join() === "createUser,saveProfile", s.log);
  const boss = await as(s, "owner@example.test");
  ok("an admin address is Corp Dev, under its own cf address", boss.status === 200 && (boss.body as any).profile.role === "corpdev" && !!s.byEmail(await cfAddress("owner@example.test", E())));
}

// ---------- a login made before: moved in place at the next sign-in ----------
const LEGACY = "00000000-0000-4000-8000-00000000aa01";
function withLegacy(email = "pat.legacy@example.test", meta: Record<string, unknown> = { provider: "email" }) {
  const s = store();
  s.addUser(email, LEGACY, meta);
  s.profiles.set(LEGACY, { id: LEGACY, username: "pat", display_name: "Pat Legacy", role: "reader" });
  const saved = [{ owner: LEGACY, what: "a saved search" }, { owner: LEGACY, what: "an answer" }];   // rows tied to the id
  return { s, saved };
}
{
  const { s, saved } = withLegacy();
  const cf = await cfAddress("pat.legacy@example.test", E());
  const r = await as(s, "pat.legacy@example.test", { SNL_ADMIN_EMAILS: "pat.legacy@example.test" });
  const u = s.users.get(LEGACY)!;
  ok("a login under the real address is moved in place: the same id, now under the cf address", r.status === 200 && (r.body as any).profile.id === LEGACY && u.email === cf && s.users.size === 1, { body: r.body, users: [...s.users.values()] });
  ok("... the old address no longer finds a user", !s.byEmail("pat.legacy@example.test") && (await s.findUser("pat.legacy@example.test")) === null);
  ok("... the mark is set, with the real address", u.meta.snl_signon === "cloudflare" && u.meta.snl_email === "pat.legacy@example.test" && typeof u.meta.snl_signon_first === "string" && u.meta.provider === "email");
  ok("... the mark goes on first, then the address changes, then the session is minted for the cf address", writes(s).slice(0, 2).join() === "setMeta,moveUser" && JSON.stringify(s.mintedFor) === JSON.stringify([cf]) && s.log.indexOf("mint") > s.log.indexOf("moveUser"), s.log);
  ok("... the profile, username and name are kept; only the role follows the admin list", JSON.stringify(s.profiles.get(LEGACY)) === JSON.stringify({ id: LEGACY, username: "pat", display_name: "Pat Legacy", role: "corpdev" }) && (r.body as any).profile.username === "pat" && (r.body as any).profile.email === "pat.legacy@example.test");
  ok("... saved rows stay with the person, since the id is the same", saved.every((x) => x.owner === (r.body as any).profile.id));
  const n = said.length;
  const again = await as(s, "pat.legacy@example.test");
  ok("the next sign-in uses the moved login as it is: no second move", again.status === 200 && (again.body as any).profile.id === LEGACY && writes(s).filter((l) => l === "moveUser").length === 1 && said.length === n);
}

// ---------- the move failing never refuses the sign-in ----------
for (const [label, fail] of [["the admin API refuses the address change", "moveUser"], ["the mark can't be written", "setMeta"]] as const) {
  const { s } = withLegacy();
  s.failOnce.push(fail);
  const cf = await cfAddress("pat.legacy@example.test", E());
  const n = said.length;
  const r = await as(s, "pat.legacy@example.test");
  const lines = said.slice(n);
  ok(`${label}: the sign-in still succeeds, the old way, under the real address`, r.status === 200 && (r.body as any).profile.id === LEGACY && s.mintedFor.at(-1) === "pat.legacy@example.test" && s.users.get(LEGACY)!.email === "pat.legacy@example.test", { r, mintedFor: s.mintedFor });
  ok(`${label}: one line is logged saying a login could not be moved, without the address`, lines.length === 1 && /^snl-signin: a login could not be moved to its new sign-in address \((move_user|set_meta)\); signed in the old way, and it moves at the next sign-in$/.test(lines[0]) && !lines[0].includes("@"), lines);
  const r2 = await as(s, "pat.legacy@example.test");
  ok(`${label}: the next sign-in completes the move, with one user throughout`, r2.status === 200 && (r2.body as any).profile.id === LEGACY && s.users.get(LEGACY)!.email === cf && s.users.get(LEGACY)!.meta.snl_email === "pat.legacy@example.test" && s.users.size === 1 && s.profiles.size === 1 && s.mintedFor.at(-1) === cf);
}
{
  // Minting for the new address fails right after the move: the address goes back, the person is signed in the old way.
  const { s } = withLegacy();
  const cf = await cfAddress("pat.legacy@example.test", E());
  s.failOnce.push("mint:" + cf);
  const n = said.length;
  const r = await as(s, "pat.legacy@example.test");
  const u = s.users.get(LEGACY)!;
  ok("minting for the new address fails right after the move: still signed in, the old way, under the real address", r.status === 200 && (r.body as any).profile.id === LEGACY && s.mintedFor.at(-1) === "pat.legacy@example.test" && u.email === "pat.legacy@example.test", { r, u });
  ok("... the address went back but the mark stayed, and one line says the login wasn't moved", u.meta.snl_email === "pat.legacy@example.test" && said.slice(n).length === 1 && /could not be moved/.test(said[n]) && !said[n].includes("@"));
  const r2 = await as(s, "pat.legacy@example.test");
  ok("... the next sign-in completes the move: same id, one user", r2.status === 200 && (r2.body as any).profile.id === LEGACY && u.email === cf && s.users.size === 1 && s.mintedFor.at(-1) === cf);
}
{
  // The move reports an error, but the address did change (another sign-in at the same moment moved it): minted where it is.
  const { s } = withLegacy();
  const cf = await cfAddress("pat.legacy@example.test", E());
  const move = s.moveUser.bind(s);
  s.moveUser = async (id: string, email: string, meta: Record<string, unknown>) => { await move(id, email, meta); throw Object.assign(new Error("made-up"), { name: "move_user" }); };
  const r = await as(s, "pat.legacy@example.test");
  ok("a move that errors after it went through: signed in under the cf address, nothing duplicated", r.status === 200 && s.mintedFor.at(-1) === cf && s.users.size === 1 && (r.body as any).profile.id === LEGACY);
}

// ---------- half-moved users are recovered, never duplicated ----------
{
  // the mark on, the address not changed yet
  const { s } = withLegacy("pat.legacy@example.test", { provider: "email", snl_signon: "cloudflare", snl_email: "pat.legacy@example.test", snl_signon_first: "2026-11-01T00:00:00.000Z" });
  const cf = await cfAddress("pat.legacy@example.test", E());
  const r = await as(s, "pat.legacy@example.test");
  const u = s.users.get(LEGACY)!;
  ok("half moved (mark on, address still real): the next sign-in finishes the move, same id, no second user", r.status === 200 && (r.body as any).profile.id === LEGACY && u.email === cf && s.users.size === 1 && !writes(s).includes("createUser") && !writes(s).includes("setMeta"), s.log);
  ok("... and keeps when the person first signed on", u.meta.snl_signon_first === "2026-11-01T00:00:00.000Z");
}
{
  // the address changed but the second call's metadata didn't land: the mark written first is there
  const { s } = withLegacy();
  const cf = await cfAddress("pat.legacy@example.test", E());
  s.failOnce.push("moveUser:meta");
  s.users.get(LEGACY)!.meta = { provider: "email" };
  const r = await as(s, "pat.legacy@example.test");
  const u = s.users.get(LEGACY)!;
  ok("half moved (address changed, the move's own metadata missing): the mark written first is there, so it is used", r.status === 200 && u.email === cf && u.meta.snl_email === "pat.legacy@example.test" && s.mintedFor.at(-1) === cf);
  const r2 = await as(s, "pat.legacy@example.test");
  ok("... and the next sign-in finds it under the cf address: same id, one user", r2.status === 200 && (r2.body as any).profile.id === LEGACY && s.users.size === 1);
}
{
  // two sign-ins of the same person at once, on a login still under the real address
  const { s } = withLegacy();
  const [a, b] = await Promise.all([as(s, "pat.legacy@example.test"), as(s, "pat.legacy@example.test")]);
  ok("two sign-ins at once on a login still to be moved: both succeed, on the same id, one user", a.status === 200 && b.status === 200 && (a.body as any).profile.id === LEGACY && (b.body as any).profile.id === LEGACY && s.users.size === 1 && s.users.get(LEGACY)!.email === (await cfAddress("pat.legacy@example.test", E())), [a, b]);
}

// ---------- never take over a login sign-on didn't make ----------
{
  const s = store();
  const cf = await cfAddress("sam@example.test", E());
  s.addUser(cf, "00000000-0000-4000-8000-00000000bb01", { provider: "email" });
  s.profiles.set("00000000-0000-4000-8000-00000000bb01", { id: "00000000-0000-4000-8000-00000000bb01", username: "odd", display_name: "Odd", role: "corpdev" });
  const before = snapshot(s);
  const r = await as(s, "sam@example.test");
  ok("a user at the cf address without the mark: refused 403 not_ours, plainly, and nothing changed", r.status === 403 && r.body.error === "not_ours" && r.body.message === MSG.notOurs && snapshot(s) === before && writes(s).length === 0 && s.minted.length === 0, r);
  s.users.get("00000000-0000-4000-8000-00000000bb01")!.meta = { snl_signon: "cloudflare", snl_email: "someone.else@example.test" };
  const before2 = snapshot(s);
  const r2 = await as(s, "sam@example.test");
  ok("a user at the cf address marked for another address: refused too, nothing changed", r2.status === 403 && r2.body.error === "not_ours" && snapshot(s) === before2 && s.minted.length === 0);
}
{
  const { s } = withLegacy("sam@example.test", { provider: "email", snl_signon: "cloudflare", snl_email: "someone.else@example.test" });
  const before = snapshot(s);
  const r = await as(s, "sam@example.test");
  ok("a user at the real address marked for another address: refused, never moved", r.status === 403 && r.body.error === "not_ours" && snapshot(s) === before && writes(s).length === 0);
}
{
  // the collision: a Cloudflare address equal to an existing username login's sign-in address
  const s = store();
  s.addUser("corpdev1@snl-lookup.local", "00000000-0000-4000-8000-00000000cc01");
  s.profiles.set("00000000-0000-4000-8000-00000000cc01", { id: "00000000-0000-4000-8000-00000000cc01", username: "corpdev1", display_name: "Corp Dev 1", role: "corpdev" });
  const before = snapshot(s);
  const r = await as(s, "corpdev1@snl-lookup.local");
  ok("a Cloudflare address equal to a username login's address: refused 403 username_login, plainly", r.status === 403 && r.body.error === "username_login" && r.body.message === MSG.usernameLogin, r);
  ok("... the username login is untouched: not moved, not marked, no session minted for it, no new user", snapshot(s) === before && writes(s).length === 0 && s.minted.length === 0 && s.users.get("00000000-0000-4000-8000-00000000cc01")!.password === "old");
  s.addUser("corpdev2@logins.example.test", "00000000-0000-4000-8000-00000000cc02");
  const r2 = await as(s, "corpdev2@logins.example.test", { USERNAME_DOMAIN: "logins.example.test" });
  ok("... the same at a USERNAME_DOMAIN that was changed", r2.status === 403 && r2.body.error === "username_login" && s.users.get("00000000-0000-4000-8000-00000000cc02")!.email === "corpdev2@logins.example.test");
}

// ---------- two first sign-ins at once ----------
{
  const s = store();
  const [a, b] = await Promise.all([as(s, "new.person@example.test"), as(s, "new.person@example.test")]);
  ok("two first sign-ins at once: both succeed, one user, one profile, no error", a.status === 200 && b.status === 200 && (a.body as any).profile.id === (b.body as any).profile.id && s.users.size === 1 && s.profiles.size === 1 && (a.body as any).profile.username === "new.person", [a, b]);
  ok("... the second creation found the first one's login (\"already exists\" looks it up again)", s.log.filter((l) => l === "createUser").length === 2);
}
{
  // Two different people whose addresses give the same username, signing in for the first time at once.
  const s = store();
  const [a, b] = await Promise.all([as(s, "kim@example.test"), as(s, "kim@other.example.test")]);
  const names = [(a.body as any).profile?.username, (b.body as any).profile?.username].sort();
  ok("two people at once wanting the same username: both succeed, one gets a number, no two profiles share a name", a.status === 200 && b.status === 200 && JSON.stringify(names) === '["kim","kim-2"]' && s.profiles.size === 2, [a, b]);
}

// ---------- the sign-in record and the owner's notice keep the real address ----------
{
  const s = store();
  const rows: SigninRow[] = [];
  const log: SigninLog = { async add(r) { rows.push(r); return true; }, async touch() {}, async setNotice() {}, async dropOld() {}, async present() { return true; } };
  const mails: any[] = [];
  const fetch = (async (input: Request | URL | string, init?: RequestInit) => {
    const u = String(input instanceof Request ? input.url : input);
    if (u.includes("/cdn-cgi/access/certs")) return kit.fetch(input as any);
    mails.push(JSON.parse(String(init?.body ?? "{}")));
    return new Response(JSON.stringify({ id: "made-up-email-id" }), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof globalThis.fetch;
  const req = new Request("https://x.supabase.co/functions/v1/snl-signin", { method: "POST", headers: { "content-type": "application/json", "Cf-Access-Jwt-Assertion": await tokenFor("lee@example.test") }, body: "{}" });
  const res: Response = await quietly(() => fn.handle(req, { env: E({ RESEND_API_KEY: "re_made_up", WATCH_FROM: "SNL lookup <watch@example.test>" }), fetch, now: () => clock.now, store: s, keys: keys(), log, background: null, seen: new Map() }));
  const body = await res.json();
  ok("through the function: the answer's profile email is the real address", res.status === 200 && body.profile.email === "lee@example.test");
  ok("the sign-in record holds the real address, never the cf one", rows.length === 1 && rows[0].email === "lee@example.test");
  ok("the owner's notice names the real address, never the cf one", mails.length === 1 && JSON.stringify(mails[0]).includes("lee@example.test") && !/cf-[0-9a-f]{20}/.test(JSON.stringify(mails[0])), mails);
}

// ---------- status: counts of the move, Corp Dev only ----------
{
  const s = store();
  s.addUser("corpdev1@snl-lookup.local");
  s.addUser("old.one@example.test"); s.addUser("old.two@example.test", undefined, { snl_signon: "cloudflare", snl_email: "old.two@example.test" });
  await as(s, "moved.one@example.test");
  s.addUser(await cfAddress("stray@example.test", E()));   // a cf address without the mark: not counted as moved
  ok("counts: logins under a cf address with the mark, and logins still under a real address", JSON.stringify(await loginCounts(s, E())) === JSON.stringify({ moved: 1, notMoved: 2 }), await loginCounts(s, E()));
  ok("counts: none without a store, null when the users can't be listed", (await loginCounts(null, E())) === null && (await loginCounts({ ...s, allUsers: async () => { throw new Error("down"); } } as any, E())) === null);
  const status = async (who: any, st: unknown = s) => {
    const res: Response = await fn.handle(new Request("https://x.supabase.co/functions/v1/snl-signin", { method: "POST", headers: { Authorization: "Bearer u", apikey: "k", "content-type": "application/json" }, body: JSON.stringify({ action: "status" }) }),
      { env: E(), fetch: kit.fetch, whoIs: who, log: null, store: st });
    return { res, body: await res.json() };
  };
  const a = await status(corpdev);
  ok("status for Corp Dev adds the counts", a.res.status === 200 && JSON.stringify(a.body.logins) === JSON.stringify({ moved: 1, notMoved: 2 }), a.body);
  ok("status never names an address or a username", !JSON.stringify(a.body).includes("@") && !/old\.|moved\.one|corpdev1/.test(JSON.stringify(a.body)));
  ok("status refuses readers and callers not signed in", (await status(reader)).res.status === 403 && (await status(nobody)).res.status === 401);
  ok("status without a store leaves the counts out", !("logins" in (await status(corpdev, null)).body));
}

// ---------- the invariant ----------
{
  const toToken = made.filter((m) => used.has(m.email));
  ok("no user the function creates or moves has an Auth email equal to an address a token was issued for", made.filter((m) => m.how === "create").length >= 8 && made.filter((m) => m.how === "move").length >= 8 && made.every((m) => m.how === "move" || !used.has(m.email)), made);
  ok("... the one exception is putting the address back when no session could be made for the new one (that sign-in only)", toToken.length === 1 && toToken[0].how === "move" && toToken[0].email === "pat.legacy@example.test", toToken);
}

// ---------- nothing secret in the log ----------
ok("no log line holds an address, a token or a username", said.length > 0 && !said.some((l) => /@|eyJ|pat\b|jane|corpdev1/.test(l)), said.filter((l) => /@|eyJ|pat\b|jane|corpdev1/.test(l)));

// ---------- the real store: the calls supabase-js 2.119.0 makes, against a stand-in for Supabase Auth and the database ----------
{
  const SEC = Math.floor(clock.now / 1000);
  type SU = { id: string; email: string; app_metadata: Record<string, unknown>; email_confirmed_at: string | null };
  const calls: { method: string; path: string; auth: string; body: any }[] = [];
  const users = new Map<string, SU>(), profiles = new Map<string, any>();
  let refuseEmailChange = false;
  const OLD = "00000000-0000-4000-8000-00000000dd01";
  users.set(OLD, { id: OLD, email: "robin@example.test", app_metadata: { provider: "email" }, email_confirmed_at: "2026-11-01T00:00:00Z" });
  profiles.set(OLD, { id: OLD, username: "robin", display_name: "Robin", role: "reader" });
  const fake = (async (input: Request | URL | string, init?: RequestInit) => {
    const r = input instanceof Request ? input : new Request(String(input), init);
    const u = new URL(r.url);
    if (u.host === kit.team) return kit.fetch(r.url as any);
    const body = r.method === "GET" || r.method === "HEAD" ? null : await r.text().then((t) => (t ? JSON.parse(t) : null));
    calls.push({ method: r.method, path: u.pathname + u.search, auth: r.headers.get("authorization") ?? "", body });
    const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
    const view = (x: SU) => ({ id: x.id, aud: "authenticated", role: "authenticated", email: x.email, app_metadata: x.app_metadata, user_metadata: {}, email_confirmed_at: x.email_confirmed_at });
    if (u.pathname === "/auth/v1/admin/users" && r.method === "GET") {
      const page = +(u.searchParams.get("page") ?? 1), per = +(u.searchParams.get("per_page") ?? 50);
      return j({ users: [...users.values()].slice((page - 1) * per, page * per).map(view), aud: "authenticated" });
    }
    if (u.pathname === "/auth/v1/admin/users" && r.method === "POST") {
      if ([...users.values()].some((x) => x.email === body.email)) return j({ code: 422, error_code: "email_exists", msg: "A user with this email address has already been registered" }, 422);
      const id = `00000000-0000-4000-8000-${String(users.size + 1).padStart(12, "0")}`;
      users.set(id, { id, email: body.email, app_metadata: { provider: "email", ...(body.app_metadata ?? {}) }, email_confirmed_at: body.email_confirm ? "2026-11-13T12:00:00Z" : null });
      return j(view(users.get(id)!));
    }
    const m = u.pathname.match(/^\/auth\/v1\/admin\/users\/([^/]+)$/);
    if (m && r.method === "GET") { const x = users.get(m[1]); return x ? j(view(x)) : j({ code: 404, error_code: "user_not_found", msg: "User not found" }, 404); }
    if (m && r.method === "PUT") {
      const x = users.get(m[1])!;
      if (body.email && refuseEmailChange) return j({ code: 422, error_code: "validation_failed", msg: "Unable to validate email address: invalid format" }, 422);
      if (body.email && [...users.values()].some((y) => y.email === body.email && y.id !== x.id)) return j({ code: 422, error_code: "email_exists", msg: "A user with this email address has already been registered" }, 422);
      if (body.email) { x.email = body.email; x.email_confirmed_at = body.email_confirm ? "2026-11-13T12:00:00Z" : null; }
      for (const [k, v] of Object.entries(body.app_metadata ?? {})) x.app_metadata[k] = v;   // merged, as Supabase Auth merges it
      return j(view(x));
    }
    if (u.pathname === "/auth/v1/admin/generate_link") {
      const x = [...users.values()].find((y) => y.email === body.email);
      if (!x) return j({ code: 404, error_code: "user_not_found", msg: "User not found" }, 404);
      return j({ ...view(x), action_link: "https://x.supabase.co/auth/v1/verify?token=made-up", email_otp: "000000", hashed_token: "hash-" + x.id, redirect_to: "", verification_type: "magiclink" });
    }
    if (u.pathname === "/auth/v1/verify") {
      const id = String(body.token_hash).replace(/^hash-/, "");
      return j({ access_token: "access-" + id, token_type: "bearer", expires_in: 3600, expires_at: SEC + 3600, refresh_token: "refresh-SECRET", user: view(users.get(id)!) });
    }
    if (u.pathname === "/rest/v1/profiles") {
      const filt = [...u.searchParams.entries()].find(([k]) => k === "id" || k === "username");
      const match = (p: any) => !filt || p[filt[0]] === filt[1].replace(/^eq\./, "");
      if (r.method === "GET") {
        const row = [...profiles.values()].find(match), single = r.headers.get("accept")?.includes("vnd.pgrst.object");
        return row ? j(single ? row : [row]) : (single ? j({ code: "PGRST116", message: "0 rows" }, 406) : j([]));
      }
      if (r.method === "POST") { profiles.set(body.id, { ...(profiles.get(body.id) ?? {}), ...body }); return new Response(null, { status: 201 }); }
    }
    return j({ message: "no stand-in for " + r.method + " " + u.pathname }, 404);
  }) as unknown as typeof fetch;
  const real = supabaseSigninStore(env({ SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-key-made-up" }), fake, () => clock.now)!;
  const go = async (email: string) => await quietly(async () => signIn(await tokenFor(email), { env: E(), store: real, keys: keys(), now: clock.now }));

  // a new login
  const r1 = await go("ash@example.test");
  const cfAsh = await cfAddress("ash@example.test", E());
  const create = calls.find((c) => c.path === "/auth/v1/admin/users" && c.method === "POST");
  ok("real store: a new user is created at the cf address, confirmed, a long random password, the real address only in app_metadata", r1.status === 200 && create?.body.email === cfAsh && create.body.email_confirm === true && create.body.password.length >= 60 && JSON.stringify(Object.keys(create.body.app_metadata).sort()) === '["snl_email","snl_signon","snl_signon_first"]' && create.body.app_metadata.snl_email === "ash@example.test" && create.body.app_metadata.snl_signon === "cloudflare" && !("user_metadata" in create.body), create);
  ok("real store: users are found by listing them, 200 a page", calls.some((c) => c.method === "GET" && /^\/auth\/v1\/admin\/users\?/.test(c.path) && /per_page=200/.test(c.path) && /page=1/.test(c.path)), calls.map((c) => c.method + " " + c.path));
  const gen1 = calls.find((c) => c.path === "/auth/v1/admin/generate_link");
  ok("real store: the link is generated for the cf address", gen1?.body.type === "magiclink" && gen1?.body.email === cfAsh);

  // a login made before: moved in place
  calls.length = 0;
  const r2 = await go("robin@example.test");
  const cfRobin = await cfAddress("robin@example.test", E());
  const puts = calls.filter((c) => c.method === "PUT");
  ok("real store: a login under the real address is moved with two admin updates on its own id", r2.status === 200 && puts.length === 2 && puts.every((c) => c.path === `/auth/v1/admin/users/${OLD}`), calls.map((c) => [c.method, c.path, c.body]));
  ok("real store: first the mark alone", JSON.stringify(Object.keys(puts[0].body)) === '["app_metadata"]' && puts[0].body.app_metadata.snl_signon === "cloudflare" && puts[0].body.app_metadata.snl_email === "robin@example.test", puts[0]?.body);
  ok("real store: then exactly the email change: {email: <cf address>, email_confirm: true, app_metadata: <the mark>}", JSON.stringify(Object.keys(puts[1].body).sort()) === '["app_metadata","email","email_confirm"]' && puts[1].body.email === cfRobin && puts[1].body.email_confirm === true && JSON.stringify(puts[1].body.app_metadata) === JSON.stringify(puts[0].body.app_metadata) && JSON.stringify(Object.keys(puts[1].body.app_metadata).sort()) === '["snl_email","snl_signon","snl_signon_first"]', puts[1]?.body);
  ok("real store: no password, no ban, no new user, nothing sent to the person", !puts.some((c) => "password" in c.body || "ban_duration" in c.body) && !calls.some((c) => c.method === "POST" && c.path === "/auth/v1/admin/users") && !calls.some((c) => /\/(otp|recover|magiclink|invite)/.test(c.path)));
  const gen2 = calls.find((c) => c.path === "/auth/v1/admin/generate_link");
  ok("real store: the link is generated for the cf address, after the move", gen2?.body.email === cfRobin && calls.indexOf(gen2!) > calls.indexOf(puts[1]));
  ok("real store: the same id and profile, the old address finds no one, the new one is confirmed", (r2.body as any).profile.id === OLD && (r2.body as any).profile.username === "robin" && users.get(OLD)!.email === cfRobin && !!users.get(OLD)!.email_confirmed_at && ![...users.values()].some((x) => x.email === "robin@example.test") && users.size === 2);
  const after = calls.slice(calls.indexOf(calls.find((c) => c.path.startsWith("/auth/v1/verify"))!) + 1);
  ok("real store: every call after verifying still uses the service key", calls.every((c) => c.path.startsWith("/auth/v1/verify") || c.auth === "Bearer service-key-made-up") && after.every((c) => c.auth === "Bearer service-key-made-up"));

  // the admin API refusing the address change: signed in the old way, moved next time
  const OLD2 = "00000000-0000-4000-8000-00000000dd02";
  users.set(OLD2, { id: OLD2, email: "quinn@example.test", app_metadata: { provider: "email" }, email_confirmed_at: "2026-11-01T00:00:00Z" });
  profiles.set(OLD2, { id: OLD2, username: "quinn", display_name: "Quinn", role: "reader" });
  refuseEmailChange = true; calls.length = 0;
  const r3 = await go("quinn@example.test");
  const gen3 = calls.find((c) => c.path === "/auth/v1/admin/generate_link");
  ok("real store: the address change refused (422): signed in the old way, the link generated for the real address", r3.status === 200 && (r3.body as any).profile.id === OLD2 && gen3?.body.email === "quinn@example.test" && users.get(OLD2)!.email === "quinn@example.test" && users.get(OLD2)!.app_metadata.snl_email === "quinn@example.test", { r3, calls: calls.map((c) => [c.method, c.path]) });
  ok("real store: ... the user is looked up again by id before falling back", calls.some((c) => c.method === "GET" && c.path === `/auth/v1/admin/users/${OLD2}`));
  refuseEmailChange = false; calls.length = 0;
  const r4 = await go("quinn@example.test");
  const cfQuinn = await cfAddress("quinn@example.test", E());
  const puts4 = calls.filter((c) => c.method === "PUT");
  ok("real store: the next sign-in moves it (the mark already on, so only the address change)", r4.status === 200 && (r4.body as any).profile.id === OLD2 && puts4.length === 1 && puts4[0].body.email === cfQuinn && users.get(OLD2)!.email === cfQuinn && users.size === 3, calls.map((c) => [c.method, c.path, c.body]));

  ok("real store: no user holds an address a token was issued for", ![...users.values()].some((x) => used.has(x.email)));
}

done();
