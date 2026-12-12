// Cloudflare sign-on: turns a Cloudflare Access sign-in into a Supabase session (the snl-signin function).
//
// The site is served by a Cloudflare Worker behind Cloudflare Access. Access adds a signed token, the header
// Cf-Access-Jwt-Assertion, to every request it lets through; the Worker passes that token on to snl-signin.
// This file checks the token again, itself, against the Cloudflare team's public keys (it never trusts the
// Worker), finds or creates the Supabase user with that email address, keeps their profile and role up to date,
// and mints a short Supabase session for them. Only the access token goes back: never the refresh token, so a
// person removed in Cloudflare cannot keep renewing their Supabase session.
//
// Settings (supabase secrets set ...):
//   CF_ACCESS_TEAM_DOMAIN  the team domain, <team>.cloudflareaccess.com (with or without https://)
//   CF_ACCESS_AUD          the Access application's Audience (AUD) tag; several may be comma-separated
//   SNL_ADMIN_EMAILS       emails that get the Corp Dev role, comma-separated, any letter case. Everyone else is a
//                          reader. The role follows this list at every sign-in, up and down. An entry with a
//                          character outside ASCII is dropped (it never matches).
//   USERNAME_DOMAIN        optional, the same value as for scripts/logins.mjs (default snl-lookup.local): the domain
//                          of the sign-in addresses Supabase holds for the username-and-password logins and for the
//                          logins this function makes (below). It must be a domain where no mailbox receives mail:
//                          never a company domain with a catch-all mailbox, or the cf-... addresses below would get
//                          mail again.
// Without the first two, nothing is minted and the answer says sign-in isn't set up yet.
//
// Logins this function makes are never reachable by email. Supabase holds each under
// cf-<SHA-256 of the lower-cased address, first 56 hex digits>@USERNAME_DOMAIN, which no mailbox receives, so nobody
// can get a session for one from Supabase Auth directly (a one-time code, a magic link or a password reset sent to
// their own mailbox). The real address is kept only in the user's app_metadata (snl_signon "cloudflare", snl_email,
// snl_signon_first), which only the service key can write.
//
// Logins made before this held the person's real address. Each is moved, in place, at that person's next sign-in:
// the same Supabase user (same id, so the profile, saved work and history stay theirs) gets the mark, then the
// cf-... address. If the move fails, the person is signed in the old way for that request and the move is tried
// again next time: a live site never locks someone out because of it. The mark is written before the address
// changes, so a move cut off half way always leaves a user that the next sign-in recognises and finishes moving.
// A user found at the cf-... address without the mark for that very address is never taken over, and a login at
// USERNAME_DOMAIN (a username-and-password login) is never moved or minted for from a Cloudflare sign-in.
//
// What Cloudflare documents (checked 18 Nov 2026): the token is RS256, signed with keys published at
// https://<team>.cloudflareaccess.com/cdn-cgi/access/certs (two keys, rotated every 6 weeks); iss is
// https://<team>.cloudflareaccess.com, aud a list holding the application's AUD tag, email the address the
// identity provider verified; a service token has no email.

import { createClient } from "npm:@supabase/supabase-js@2.119.0";
import { type Env, serviceKey } from "./http.ts";

export type AccessSettings = { team: string; auds: string[] };
export type Role = "corpdev" | "reader";

/** The team domain as a bare host name, or null when it isn't one. */
export function teamHost(v: string | undefined | null): string | null {
  // Forgiving about how it was pasted, the same way as the Worker: quotes round it, https://, a whole sign-in
  // address (the host is kept), or the team name alone (".cloudflareaccess.com" is added).
  let s = String(v ?? "").trim().replace(/^["'`]+|["'`]+$/g, "").trim().toLowerCase();
  s = s.replace(/^https:\/\//, "").replace(/[\/?#].*$/, "");
  if (/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)) s += ".cloudflareaccess.com";
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(s) ? s : null;
}

/** The two Access settings, or null when either is missing: then nothing is minted. */
export function accessSettings(env: Env): AccessSettings | null {
  const team = teamHost(env("CF_ACCESS_TEAM_DOMAIN"));
  const auds = String(env("CF_ACCESS_AUD") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return team && auds.length ? { team, auds } : null;
}

/** Any character outside ASCII. Addresses holding one are refused before they are compared or lower-cased, so no
    Unicode case or look-alike rule can make two different addresses match. */
export const NON_ASCII = /[^\x00-\x7f]/;

/** The admin list, lower-cased, blanks dropped. An entry with a non-ASCII character is dropped, so it never matches.
    An empty or missing setting means nobody is an admin. */
export function adminEmails(setting: string | undefined): Set<string> {
  return new Set(String(setting ?? "").split(",").filter((s) => !NON_ASCII.test(s)).map((s) => s.trim().toLowerCase()).filter(Boolean));
}

export function roleFor(email: string, env: Env): Role {
  if (NON_ASCII.test(email)) return "reader";
  return adminEmails(env("SNL_ADMIN_EMAILS")).has(email.trim().toLowerCase()) ? "corpdev" : "reader";
}

/** The domain of the username-and-password logins' sign-in addresses, as scripts/logins.mjs uses it. */
export function usernameDomain(env: Env): string {
  return String(env("USERNAME_DOMAIN") ?? "").trim().toLowerCase() || "snl-lookup.local";
}

/** The sign-in address Supabase holds for a login this function makes: cf-<SHA-256 of the lower-cased address, hex>
    @USERNAME_DOMAIN. Found again from the address alone, and no mailbox receives it. The hash is cut to 56 hex
    digits (224 bits) because the part before the @ may be at most 64 characters. */
export async function cfAddress(email: string, env: Env): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email.trim().toLowerCase()));
  const hex = [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `cf-${hex.slice(0, 56)}@${usernameDomain(env)}`;
}
/** A sign-in address of the cf-... form at this site's USERNAME_DOMAIN. */
export const isCfAddress = (authEmail: string, env: Env) => /^cf-[0-9a-f]{56}@/.test(authEmail) && authEmail.endsWith("@" + usernameDomain(env));
/** A sign-in address at USERNAME_DOMAIN: a username-and-password login's, or a cf-... one. */
export const atUsernameDomain = (authEmail: string, env: Env) => authEmail.trim().toLowerCase().endsWith("@" + usernameDomain(env));

const EMAIL = /^[^\s@",;<>]+@[^\s@",;<>]+\.[^\s@",;<>]+$/;
export const cleanEmail = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const e = v.trim().toLowerCase();
  return e.length <= 254 && EMAIL.test(e) ? e : null;
};

/** "jane.doe+x@calloway.example" -> "Jane Doe": a readable name until the person has one of their own. */
export function displayNameFrom(email: string): string {
  const local = email.split("@")[0].replace(/\+.*$/, "");
  const words = local.split(/[._-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1));
  return (words.join(" ") || local || email).slice(0, 80);
}

/** A username that fits the profiles table (2 to 40 of a-z 0-9 . _ -): the part of the address before the @. */
export function usernameBase(email: string): string {
  let u = email.split("@")[0].replace(/\+.*$/, "").toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/-{2,}/g, "-").replace(/^[-.]+|[-.]+$/g, "");
  u = u.slice(0, 36).replace(/[-.]+$/, "");
  return u.length >= 2 ? u : (u + "-user").replace(/^-/, "");
}

// ---------- the Access token ----------

export type Jwk = { kid?: string; kty?: string; n?: string; e?: string; alg?: string; use?: string };
type KeyAnswer = { key: Jwk } | { missing: true } | { unavailable: true };

/** Cloudflare's public keys, kept for an hour and fetched again when a token names a key not seen yet (rotation).
    One store serves every request of a running function. */
export class KeyStore {
  private keys: Jwk[] | null = null;
  private at = 0;
  private team = "";
  fetches = 0;
  constructor(private fetchFn: typeof fetch, private now: () => number = Date.now) {}

  private async load(team: string): Promise<boolean> {
    this.fetches++;
    try {
      const signal = typeof AbortSignal !== "undefined" && "timeout" in AbortSignal ? AbortSignal.timeout(5000) : undefined;
      const r = await this.fetchFn(`https://${team}/cdn-cgi/access/certs`, { signal });
      if (!r.ok) return false;
      const body = await r.json();
      const keys = Array.isArray(body?.keys) ? body.keys.filter((k: Jwk) => k && typeof k === "object" && typeof k.kid === "string" && k.kty === "RSA" && typeof k.n === "string" && typeof k.e === "string") : null;
      if (!keys) return false;
      this.keys = keys; this.at = this.now(); this.team = team;
      return true;
    } catch { return false; }
  }

  async find(team: string, kid: string): Promise<KeyAnswer> {
    if (this.team !== team) { this.keys = null; this.at = 0; }
    if (!this.keys || this.now() - this.at > 3600_000) {
      if (!(await this.load(team))) return { unavailable: true };
    }
    let key = this.keys!.find((k) => k.kid === kid);
    // A key id not seen yet: Cloudflare may have rotated its keys. Ask again, at most every 10 seconds.
    if (!key && this.now() - this.at > 10_000) {
      if (!(await this.load(team))) return { unavailable: true };
      key = this.keys!.find((k) => k.kid === kid);
    }
    return key ? { key } : { missing: true };
  }
}

export type Refusal = "missing" | "malformed" | "algorithm" | "issuer" | "audience" | "expired" | "early" | "key" | "signature" | "no_email" | "non_ascii" | "keys_unavailable";
/** iat and exp are the token's own issue and expiry times (seconds): the same for every request of one Access
    session, so they tell one sign-in from the next (sign-in notices, signins.ts). iat is null when the token has none. */
export type Checked = { ok: true; email: string; sub: string; iat: number | null; exp: number } | { ok: false; why: Refusal };

function b64url(s: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) return null;
  try { return Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0)); }
  catch { return null; }
}
function jsonPart(s: string): Record<string, unknown> | null {
  const bytes = b64url(s);
  if (!bytes) return null;
  try { const v = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); return v && typeof v === "object" && !Array.isArray(v) ? v : null; }
  catch { return null; }
}

/** Checks a Cloudflare Access application token: RS256 only, signed by one of the team's keys, issued by the
    team, for one of the expected audiences, inside its time window, and carrying a verified email. */
export async function checkAccessToken(token: string | null | undefined, settings: AccessSettings, keys: KeyStore, nowMs: number): Promise<Checked> {
  if (!token) return { ok: false, why: "missing" };
  if (token.length > 16_384) return { ok: false, why: "malformed" };
  const part = token.split(".");
  if (part.length !== 3 || !part[2]) return { ok: false, why: "malformed" };
  const head = jsonPart(part[0]), claims = jsonPart(part[1]), sig = b64url(part[2]);
  if (!head || !claims || !sig || !sig.length) return { ok: false, why: "malformed" };
  if (head.alg !== "RS256") return { ok: false, why: "algorithm" };
  if (typeof head.kid !== "string" || !head.kid) return { ok: false, why: "malformed" };
  if (claims.iss !== `https://${settings.team}`) return { ok: false, why: "issuer" };
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.some((a) => typeof a === "string" && settings.auds.includes(a))) return { ok: false, why: "audience" };
  const now = nowMs / 1000;
  if (typeof claims.exp !== "number" || !(claims.exp > now)) return { ok: false, why: "expired" };
  if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || claims.nbf > now + 30)) return { ok: false, why: "early" };
  const found = await keys.find(settings.team, head.kid);
  if ("unavailable" in found) return { ok: false, why: "keys_unavailable" };
  if ("missing" in found) return { ok: false, why: "key" };
  let good = false;
  try {
    const { kty, n, e } = found.key;
    const key = await crypto.subtle.importKey("jwk", { kty, n, e, ext: true } as JsonWebKey, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    good = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sig, new TextEncoder().encode(part[0] + "." + part[1]));
  } catch { good = false; }
  if (!good) return { ok: false, why: "signature" };
  if (typeof claims.email === "string" && NON_ASCII.test(claims.email)) return { ok: false, why: "non_ascii" };
  const email = cleanEmail(claims.email);
  if (!email) return { ok: false, why: "no_email" };
  return { ok: true, email, sub: typeof claims.sub === "string" ? claims.sub : "", iat: typeof claims.iat === "number" && Number.isFinite(claims.iat) ? claims.iat : null, exp: claims.exp };
}

// ---------- the Supabase side ----------

export type Profile = { id: string; username: string; display_name: string; role: string };
/** What minting gives back. A refresh token is never part of it. */
export type Minted = { userId: string; accessToken: string; expiresAt: number };
/** What this function keeps in a Supabase user's app_metadata (only the service key can write it): snl_signon
    "cloudflare" and snl_email, the address that signs in as this login; snl_signon_first, when that was first set. */
export type Meta = { snl_signon?: string; snl_email?: string; snl_signon_first?: string; [k: string]: unknown };
/** A Supabase user: its id, its sign-in address (lower-cased) and its app_metadata. */
export type AuthUser = { id: string; email: string; meta: Meta };

/** Everything sign-on needs from Supabase, behind one small interface so tests can use a stand-in. */
export interface SigninStore {
  /** The Supabase users with these sign-in addresses (null where none), from one listing of the users. */
  findUsers(authEmails: string[]): Promise<(AuthUser | null)[]>;
  userById(id: string): Promise<AuthUser | null>;
  /** Every Supabase user (for the counts in the status action). */
  allUsers(): Promise<AuthUser[]>;
  /** Creates a confirmed user with this sign-in address, a long random password nobody knows and this app_metadata.
      null when a user with the address already exists (two first sign-ins at once). */
  createUser(authEmail: string, meta: Meta): Promise<AuthUser | null>;
  /** Removes a user this request has just made and that is not needed after all (it has no profile yet). */
  deleteUser(id: string): Promise<void>;
  /** Merges these keys into the user's app_metadata. */
  setMeta(id: string, meta: Meta): Promise<void>;
  /** Gives the user (same id) this sign-in address, confirmed and without sending any email, and merges this
      app_metadata, in one admin call. */
  moveUser(id: string, authEmail: string, meta: Meta): Promise<void>;
  /** A real Supabase session for the user with this sign-in address, made without sending any email. */
  mint(authEmail: string): Promise<Minted>;
  profile(id: string): Promise<Profile | null>;
  /** The id of the profile that has this username, or null. */
  usernameOwner(username: string): Promise<string | null>;
  saveProfile(p: Profile): Promise<void>;
}

/** who: on success only, never sent back: the verified sign-in, for the record of sign-ins (signins.ts). */
export type SigninResult = { status: number; body: Record<string, unknown>; who?: { email: string; role: Role; iat: number | null; exp: number } };

export const MSG = {
  notSetUp: "Cloudflare let you in, but sign-in isn't set up on Supabase yet. Ask the site owner to finish the set-up (README, Cloudflare sign-on).",
  signin: "Your Cloudflare sign-in couldn't be confirmed. Reload the page to sign in again.",
  noEmail: "This Cloudflare sign-in has no email address, so it can't be used here. Sign in with your email address.",
  keys: "Cloudflare's sign-in check couldn't be reached. Try again in a minute.",
  server: "Your session couldn't be started. Try again in a minute. If it keeps happening, tell the site owner.",
  nonAscii: "Your Cloudflare sign-in's email address has characters this site doesn't accept, so you can't be signed in. Ask the site owner.",
  notOurs: "Your address matches a login on this site that Cloudflare sign-on didn't make, so you can't be signed in as it. Ask the site owner.",
  usernameLogin: "Your Cloudflare address is the sign-in address of a username-and-password login on this site, so it can't be used to sign in through Cloudflare. Ask the site owner.",
};

async function pickUsername(store: SigninStore, email: string, id: string): Promise<string> {
  const base = usernameBase(email);
  for (let i = 1; i < 100; i++) {
    const name = i === 1 ? base : `${base.slice(0, 36)}-${i}`;
    const owner = await store.usernameOwner(name);
    if (!owner || owner === id) return name;
  }
  return `${base.slice(0, 27)}-${id.replace(/[^a-z0-9]/gi, "").slice(0, 12).toLowerCase()}`;
}

/** Keeps the profile in step with the sign-in: creates it the first time; afterwards changes only the role (the
    username and display name the person already has are kept). */
export async function upkeepProfile(store: SigninStore, id: string, email: string, role: Role): Promise<Profile> {
  const had = await store.profile(id);
  if (had) {
    const next = { ...had, role, display_name: had.display_name || displayNameFrom(email) };
    if (next.role !== had.role || next.display_name !== had.display_name) await store.saveProfile(next);
    return next;
  }
  const fresh: Profile = { id, username: await pickUsername(store, email, id), display_name: displayNameFrom(email), role };
  try { await store.saveProfile(fresh); }
  catch (e) {
    // Two first sign-ins at once: the other one may have written this login's profile already (the write is an
    // upsert on id), or another login may have taken the username in between (it is unique). Look again, once.
    const now = await store.profile(id);
    if (now) {
      if (now.role !== role) { await store.saveProfile({ ...now, role }); return { ...now, role }; }
      return now;
    }
    const again = { ...fresh, username: await pickUsername(store, email, id) };
    if (again.username === fresh.username) throw e;
    await store.saveProfile(again);
    return again;
  }
  return fresh;
}

const named = (name: string) => { const e = new Error(name); e.name = name; return e; };
const why = (e: unknown) => String((e as Error)?.name || "error").replace(/[^\w -]/g, "").slice(0, 40);
type Found = { minted: Minted } | { refused: { error: string; message: string; log: string } };
const NOT_OURS: Found = { refused: { error: "not_ours", message: MSG.notOurs, log: "login not made by sign-on" } };
const USERNAME_LOGIN: Found = { refused: { error: "username_login", message: MSG.usernameLogin, log: "username login" } };

/** The person's login, and a session for it. In order: the login under their cf-... address (it must carry the mark
    for this very address); a login made before this change, still under their real address, moved in place; or a
    new login. Refusals change nothing. */
async function findLogin(store: SigninStore, email: string, env: Env, nowMs: number): Promise<Found> {
  const authEmail = await cfAddress(email, env);
  const ours = (u: AuthUser) => u.meta.snl_signon === "cloudflare" && u.meta.snl_email === email;
  const sameId = (m: Minted, id: string) => { if (m.userId !== id) throw named("login_mismatch"); return m; };
  const mark = (u: AuthUser | null): Meta => ({ snl_signon: "cloudflare", snl_email: email, ...(u?.meta.snl_signon_first ? {} : { snl_signon_first: new Date(nowMs).toISOString() }) });

  // One listing of the users answers both lookups.
  const [user, legacy] = await store.findUsers([authEmail, email]);
  if (user) return ours(user) ? { minted: sameId(await store.mint(authEmail), user.id) } : NOT_OURS;

  if (legacy) {
    if (atUsernameDomain(legacy.email, env)) return USERNAME_LOGIN;
    if (legacy.meta.snl_signon !== undefined && !ours(legacy)) return NOT_OURS;
    return { minted: sameId(await moveAndMint(store, legacy, email, authEmail, mark(legacy), ours), legacy.id) };
  }

  const firstMark = mark(null);
  let made = await store.createUser(authEmail, firstMark);
  const createdHere = !!made;
  // Another first sign-in at the same moment may have made this person's login and, minting having failed there, put
  // it under their real address: then that login is theirs, and the one just made (no profile, nothing saved) goes.
  const twinOf = async (twin: AuthUser | null) => twin && twin.email === email && ours(twin) ? { minted: sameId(await moveAndMint(store, twin, email, authEmail, mark(twin), ours), twin.id) } : null;
  if (made) {
    const [twin] = await store.findUsers([email]);
    if (twin && ours(twin)) { await store.deleteUser(made.id); return (await twinOf(twin))!; }
  } else {
    // "already exists": made by another sign-in at the same moment. Look again, at both addresses.
    const [again, twin] = await store.findUsers([authEmail, email]);
    made = again;
    if (!made) { const t = await twinOf(twin); if (t) return t; }
  }
  if (!made) throw named("no_user");
  if (!ours(made)) return NOT_OURS;
  if (!createdHere) return { minted: sameId(await store.mint(authEmail), made.id) };
  try { return { minted: sameId(await store.mint(authEmail), made.id) }; }
  catch (e) {
    // A login this request just made, but no session could be made for its new address: that same user (same id,
    // mark kept) is put under the person's real address and signed in the old way. The next sign-in finds a marked
    // login under the real address and tries the move again, as for a half-moved one. Never a second user.
    console.error(`snl-signin: a login could not be moved to its new sign-in address (${why(e)}); signed in the old way, and it moves at the next sign-in`);
    await store.moveUser(made.id, email, firstMark);
    return { minted: sameId(await store.mint(email), made.id) };
  }
}

/** Moves a login made before this change from the person's real address to their cf-... address, in place (same
    id), and mints for it. The mark goes on first, then the address changes (in one call that sets the mark again),
    so a move cut off at any point leaves a user the next sign-in finishes moving. If the move or the minting after
    it fails, the person is signed in the old way, under their real address, for this request. */
async function moveAndMint(store: SigninStore, legacy: AuthUser, email: string, authEmail: string, mark: Meta, ours: (u: AuthUser) => boolean): Promise<Minted> {
  const notMoved = (e: unknown) => console.error(`snl-signin: a login could not be moved to its new sign-in address (${why(e)}); signed in the old way, and it moves at the next sign-in`);
  try {
    if (!ours(legacy)) await store.setMeta(legacy.id, mark);
    await store.moveUser(legacy.id, authEmail, mark);
  } catch (e) {
    notMoved(e);
    // Another sign-in at the same moment may have moved it after all: mint where the user is now.
    let now: AuthUser | null = null;
    try { now = await store.userById(legacy.id); } catch { /* signed in the old way below */ }
    return await store.mint(now && now.email === authEmail && ours(now) ? authEmail : email);
  }
  try { return await store.mint(authEmail); }
  catch (e) {
    // Moved, but no session could be made for the new address: the address goes back for now (the mark stays, so
    // the next sign-in moves it again) and the person is signed in the old way.
    notMoved(e);
    await store.moveUser(legacy.id, email, mark);
    return await store.mint(email);
  }
}

export type LoginCounts = { moved: number; notMoved: number };
/** For Corp Dev, counts only: how many sign-on logins are under a cf-... address, and how many logins are still
    under a person's own email address (not at USERNAME_DOMAIN; each moves at that person's next sign-in). null when
    the users can't be listed. */
export async function loginCounts(store: SigninStore | null, env: Env): Promise<LoginCounts | null> {
  if (!store) return null;
  try {
    const users = (await store.allUsers()).filter((u) => u.email);
    return { moved: users.filter((u) => isCfAddress(u.email, env) && u.meta.snl_signon === "cloudflare").length, notMoved: users.filter((u) => !atUsernameDomain(u.email, env)).length };
  } catch { return null; }
}

/** The whole sign-in: check the token, find or create the user, keep the profile, mint the session. */
export async function signIn(token: string | null, deps: { env: Env; store: SigninStore | null; keys: KeyStore; now: number }): Promise<SigninResult> {
  const settings = accessSettings(deps.env);
  if (!settings || !deps.store) return { status: 503, body: { error: "not_configured", message: MSG.notSetUp } };
  const checked = await checkAccessToken(token, settings, deps.keys, deps.now);
  if (!checked.ok) {
    console.error(`snl-signin: refused (${checked.why})`);   // the reason only: never the token or the address
    if (checked.why === "keys_unavailable") return { status: 503, body: { error: "unavailable", message: MSG.keys } };
    if (checked.why === "no_email") return { status: 403, body: { error: "no_email", message: MSG.noEmail } };
    if (checked.why === "non_ascii") return { status: 403, body: { error: "bad_address", message: MSG.nonAscii } };
    return { status: 401, body: { error: "signin", message: MSG.signin } };
  }
  const role = roleFor(checked.email, deps.env);
  try {
    const found = await findLogin(deps.store, checked.email, deps.env, deps.now);
    if ("refused" in found) {
      console.error(`snl-signin: refused (${found.refused.log})`);   // never the address
      return { status: 403, body: { error: found.refused.error, message: found.refused.message } };
    }
    const minted = found.minted;
    const profile = await upkeepProfile(deps.store, minted.userId, checked.email, role);
    return {
      status: 200,
      body: {
        // expiresIn as well as expiresAt, so a browser whose clock is wrong still renews in time
        accessToken: minted.accessToken, expiresAt: minted.expiresAt, expiresIn: Math.max(0, minted.expiresAt - Math.floor(deps.now / 1000)),
        profile: { id: profile.id, email: checked.email, username: profile.username, displayName: profile.display_name, role: profile.role },
      },
      who: { email: checked.email, role, iat: checked.iat, exp: checked.exp },
    };
  } catch (e) {
    console.error(`snl-signin: couldn't start a session (${why(e)})`);
    return { status: 500, body: { error: "server", message: MSG.server } };
  }
}

// ---------- the real store, on Supabase's admin API ----------

function randomPassword(): string {
  const b = crypto.getRandomValues(new Uint8Array(48));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const exists = (err: { code?: string; status?: number; message?: string } | null) =>
  !!err && (err.code === "email_exists" || err.code === "user_already_exists" || /already (been )?registered|already exists/i.test(err.message ?? ""));
const notFound = (err: { code?: string; message?: string } | null) => !!err && /not.?found/i.test(`${err.code ?? ""} ${err.message ?? ""}`);
// deno-lint-ignore no-explicit-any
const asUser = (u: any): AuthUser => ({ id: String(u.id), email: String(u.email ?? "").toLowerCase(), meta: (u.app_metadata ?? {}) as Meta });

/** The store on a real project, with the service key Supabase gives every function. null outside Supabase. */
export function supabaseSigninStore(env: Env, fetchFn?: typeof fetch, now: () => number = Date.now): SigninStore | null {
  const url = env("SUPABASE_URL"), key = serviceKey(env);
  if (!url || !key) return null;
  const opts = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }, ...(fetchFn ? { global: { fetch: fetchFn } } : {}) };
  const admin = createClient(url, key, opts);
  const fail = (what: string, err: { message?: string } | null): never => { const e = new Error(`${what}: ${err?.message ?? "no answer"}`); e.name = what; throw e; };
  /** Every user, a page of 200 at a time: the team is small, and this is how a user is found by address. */
  async function allUsers(): Promise<AuthUser[]> {
    const out: AuthUser[] = [];
    for (let page = 1; page < 100; page++) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
      if (error) fail("list_users", error);
      const users = data?.users ?? [];
      out.push(...users.map(asUser));
      if (users.length < 200) break;
    }
    return out;
  }
  const update = async (id: string, attrs: Record<string, unknown>, what: string) => {
    const { error } = await admin.auth.admin.updateUserById(id, attrs);
    if (error) fail(what, error);
  };
  return {
    allUsers,
    async findUsers(authEmails) { const all = await allUsers(); return authEmails.map((e) => all.find((u) => u.email === e.toLowerCase()) ?? null); },
    async userById(id) {
      const { data, error } = await admin.auth.admin.getUserById(id);
      if (notFound(error)) return null;
      if (error) fail("get_user", error);
      return data?.user ? asUser(data.user) : null;
    },
    async createUser(authEmail, meta) {
      const { data, error } = await admin.auth.admin.createUser({ email: authEmail, password: randomPassword(), email_confirm: true, app_metadata: meta });
      if (error && exists(error)) return null;
      if (error || !data?.user) fail("create_user", error);
      return asUser(data!.user);
    },
    async deleteUser(id) {
      const { error } = await admin.auth.admin.deleteUser(id);
      if (error && !notFound(error)) fail("delete_user", error);
    },
    // app_metadata can only be written with the service key, never by the person. An admin change of address sends
    // no email; email_confirm marks the new address confirmed.
    async setMeta(id, meta) { await update(id, { app_metadata: meta }, "set_meta"); },
    async moveUser(id, authEmail, meta) { await update(id, { email: authEmail, email_confirm: true, app_metadata: meta }, "move_user"); },
    async mint(email) {
      // An admin "magic link" for the user, made without sending it; its hashed token is exchanged here for a
      // session. The exchange runs on a client of its own: verifyOtp keeps the session it gets, and on the admin
      // client that would make every later database call run as the user instead of with the service key.
      const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
      const hash = data?.properties?.hashed_token;
      if (error || !hash) fail("generate_link", error);
      const once = createClient(url, key, opts);
      const { data: v, error: ve } = await once.auth.verifyOtp({ token_hash: hash!, type: "email" });
      const s = v?.session;
      if (ve || !s?.access_token || !s.user?.id) fail("verify", ve);
      const expiresAt = typeof s!.expires_at === "number" ? s!.expires_at : Math.floor(now() / 1000) + (Number(s!.expires_in) || 3600);
      return { userId: s!.user.id, accessToken: s!.access_token, expiresAt };   // the refresh token stays here
    },
    async profile(id) {
      const { data, error } = await admin.from("profiles").select("id,username,display_name,role").eq("id", id).maybeSingle();
      if (error) fail("profile", error);
      return (data as Profile | null) ?? null;
    },
    async usernameOwner(username) {
      const { data, error } = await admin.from("profiles").select("id").eq("username", username).maybeSingle();
      if (error) fail("profile", error);
      return (data as { id: string } | null)?.id ?? null;
    },
    async saveProfile(p) {
      const { error } = await admin.from("profiles").upsert({ id: p.id, username: p.username, display_name: p.display_name, role: p.role }, { onConflict: "id" });
      if (error) fail("save_profile", error);
    },
  };
}
