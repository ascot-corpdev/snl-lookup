#!/usr/bin/env node
// Manage SNL lookup logins. Runs on your own machine with the Supabase secret key.
// There is no self sign-up: this script is the only way a login is created.
//
//   node scripts/logins.mjs seed                                  create corpdev1, corpdev2
//   node scripts/logins.mjs add <username> <corpdev|reader> "<Display name>"
//                                                                 corpdev can also set up the statutory mapping; reader can only look
//   node scripts/logins.mjs reset <username>                      new random password
//   node scripts/logins.mjs remove <username>
//   node scripts/logins.mjs list
//
// Cloudflare sign-on (README, Cloudflare sign-on). People sign in through Cloudflare with their email address:
//   node scripts/logins.mjs link <username> <email>               give an existing login to the person with that address,
//                                                                 so its past answers, recent searches and saved things
//                                                                 stay with them when they sign in through Cloudflare. The
//                                                                 login goes straight under that person's sign-on address
//                                                                 (below), never their real one, and then signs in through
//                                                                 Cloudflare only
//   node scripts/logins.mjs retire-passwords [--apply]            once everyone has moved: removes the logins still on
//                                                                 made-up addresses (username@USERNAME_DOMAIN), and gives
//                                                                 every other login a new password nobody is told.
//                                                                 Without --apply it only shows what it would do.
//                                                                 Logins made by Cloudflare sign-on are kept.
//   node scripts/logins.mjs moves                                 how many logins are under an address no mailbox
//                                                                 receives, and the usernames of those still under a
//                                                                 person's own email address (each moves at that person's
//                                                                 next Cloudflare sign-in), so you can ask them to sign in
//
// Cloudflare sign-on holds each login it makes under cf-<SHA-256 of the address>@USERNAME_DOMAIN, an address no
// mailbox receives, with the real address only in the user's app_metadata (snl_signon "cloudflare", snl_email).
//
// Needs: SUPABASE_URL and SUPABASE_SECRET_KEY (the sb_secret_... key; the legacy SUPABASE_SERVICE_ROLE_KEY also works). Optional: USERNAME_DOMAIN (must match web/config.js
// and the snl-signin function's USERNAME_DOMAIN secret, and must be a domain where no mailbox receives mail).
// Passwords are printed once and never stored in plain text.

import { createClient } from "@supabase/supabase-js";
import { createHash, randomBytes, randomInt } from "node:crypto";

// Accept the URL as copied from anywhere in the dashboard: keep only https://<ref>.supabase.co
const url = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "").replace(/\/(rest|auth)\/v1$/, "");
const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const domain = process.env.USERNAME_DOMAIN || "snl-lookup.local";
if (!url || !key) {
  console.error("Set SUPABASE_URL and SUPABASE_SECRET_KEY first (Supabase dashboard > Project settings > API Keys; the secret key starts with sb_secret_).");
  process.exit(1);
}
const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

const SEED = [
  { username: "corpdev1", role: "corpdev", name: "Corp Dev 1" },
  { username: "corpdev2", role: "corpdev", name: "Corp Dev 2" },
];

function password() {
  const a = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const pick = () => Array.from({ length: 6 }, () => a[randomInt(a.length)]).join("");
  return `${pick()}-${pick()}-${pick()}`;
}
const email = (u) => `${u}@${domain}`;
function checkUsername(u) {
  if (!/^[a-z0-9._-]{2,40}$/.test(u || "")) throw new Error(`"${u}" is not a valid username: use 2 to 40 lowercase letters, numbers, dots or dashes.`);
}
async function profileOf(username) {
  const { data, error } = await sb.from("profiles").select("id,username,display_name,role").eq("username", username).maybeSingle();
  if (error) throw error;
  return data;
}

async function add(username, role, name) {
  checkUsername(username);
  if (!["corpdev", "reader"].includes(role)) throw new Error('Role must be "corpdev" or "reader".');
  if (await profileOf(username)) return { username, role, name, password: null, note: "already exists (use reset)" };
  const pw = password();
  const { data, error } = await sb.auth.admin.createUser({
    email: email(username), password: pw, email_confirm: true, user_metadata: { username },
  });
  if (error) {
    if (/invalid/i.test(error.message)) throw new Error(`Supabase rejected ${email(username)}: ${error.message}. Set USERNAME_DOMAIN to a domain your company owns where no mailbox receives mail (never one with a catch-all mailbox), and the same value in web/config.js and on the snl-signin function, then retry.`);
    throw error;
  }
  const { error: pErr } = await sb.from("profiles").insert({ id: data.user.id, username, display_name: name || username, role });
  if (pErr) { await sb.auth.admin.deleteUser(data.user.id); throw pErr; }
  return { username, role, name: name || username, password: pw };
}

async function reset(username) {
  const p = await profileOf(username);
  if (!p) throw new Error(`No login called "${username}".`);
  const pw = password();
  const { error } = await sb.auth.admin.updateUserById(p.id, { password: pw });
  if (error) throw error;
  return { username, role: p.role, name: p.display_name, password: pw };
}

async function remove(username) {
  const p = await profileOf(username);
  if (!p) throw new Error(`No login called "${username}".`);
  const { error } = await sb.auth.admin.deleteUser(p.id); // the profile row is removed with it
  if (error) throw error;
  console.log(`Removed ${username}. They are signed out the next time their session refreshes (within an hour).`);
}

// ---------- Cloudflare sign-on ----------
const EMAIL = /^[^\s@",;<>]+@[^\s@",;<>]+\.[^\s@",;<>]+$/;

async function link(username, address) {
  checkUsername(username);
  const to = String(address || "").trim().toLowerCase();
  if (!EMAIL.test(to)) throw new Error(`"${address || ""}" is not an email address. Use the address the person signs in to Cloudflare with.`);
  if (to.endsWith("@" + domain)) throw new Error(`${to} is a made-up login address. Use the person's real email address.`);
  const p = await profileOf(username);
  if (!p) throw new Error(`No login called "${username}".`);
  const { data: got, error: gErr } = await sb.auth.admin.getUserById(p.id);
  if (gErr) throw gErr;
  const me = got?.user || {}, cf = cfAddress(to);
  if (isSignOn(me) && (me.email || "").toLowerCase() === cf && me.app_metadata?.snl_email === to) { console.log(`${username} is already linked to ${to}. Nothing changed.`); return; }
  if (isSignOn(me)) throw new Error(`${username} already signs in through Cloudflare with another address. Nothing changed.`);
  const users = await allUsers();
  // The person may already have a login of their own from Cloudflare sign-on (under an address no mailbox receives).
  // Sign-on would keep using that one, so linking another would leave this one unused.
  const own = users.find((u) => u.id !== p.id && (u.email || "").toLowerCase() === cf);
  if (own) {
    const { data: op } = await sb.from("profiles").select("username").eq("id", own.id).maybeSingle();
    throw new Error(`The person with ${to} already signs in through Cloudflare with a login of their own (${op?.username || "no username yet"}). Nothing changed. Remove that login first if it has nothing worth keeping (remove <its username>), then run this again.`);
  }
  // A login still under the person's real address (made before sign-in hardening) would be left unused as well.
  if (users.some((u) => u.id !== p.id && (u.email || "").toLowerCase() === to)) throw new Error(`Another login already has ${to} (perhaps that person signed in through Cloudflare before this was run). Nothing changed. Remove that login first if it has nothing worth keeping (remove <its username>), then run this again.`);
  // Straight to the address sign-on uses for this person, with sign-on's mark: never the real address, so the login
  // is never reachable by email. An admin change of address sends no email.
  const { error } = await sb.auth.admin.updateUserById(p.id, { email: cf, email_confirm: true, app_metadata: { snl_signon: "cloudflare", snl_email: to, snl_signon_first: new Date().toISOString() } });
  if (error) {
    if (error.code === "email_exists" || /already (been )?registered|already exists/i.test(error.message || "")) throw new Error(`Another login already has ${to}'s sign-on address (perhaps that person signed in through Cloudflare before this was run). Nothing changed. Remove that login first if it has nothing worth keeping (remove <its username>), then run this again.`);
    throw error;
  }
  console.log(`Linked ${username} to ${to}. When that person signs in through Cloudflare with this address, they keep this login's past answers, recent searches and saved things.`);
  console.log(`From now on this login signs in through Cloudflare only: its username no longer works on the GitHub Pages copy, and no code or link can be emailed for it.`);
}

async function allUsers() {
  const out = [];
  for (let page = 1; page < 1000; page++) {
    const { data, error } = await sb.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    const users = data?.users || [];
    out.push(...users);
    if (users.length < 200) break;
  }
  return out;
}

/** The sign-in address Cloudflare sign-on gives a person's login (as supabase/functions/_shared/access.ts makes it). */
const cfAddress = (address) => `cf-${createHash("sha256").update(String(address).trim().toLowerCase()).digest("hex").slice(0, 56)}@${domain.trim().toLowerCase()}`;
/** A login Cloudflare sign-on made, moved or `link` gave: a cf-... address at USERNAME_DOMAIN with sign-on's mark. */
const isSignOn = (u) => /^cf-[0-9a-f]{56}@/.test((u.email || "").toLowerCase()) && (u.email || "").toLowerCase().endsWith("@" + domain.trim().toLowerCase()) && u.app_metadata?.snl_signon === "cloudflare";

async function retirePasswords(apply) {
  const { data: profiles, error } = await sb.from("profiles").select("id,username,role");
  if (error) throw error;
  const byId = new Map((profiles || []).map((p) => [p.id, p]));
  const users = await allUsers();
  // Logins made by Cloudflare sign-on also sit at USERNAME_DOMAIN, under cf-... addresses: they are kept.
  const signOn = users.filter(isSignOn);
  const madeUp = users.filter((u) => (u.email || "").toLowerCase().endsWith("@" + domain) && !signOn.includes(u));
  const real = users.filter((u) => !madeUp.includes(u) && !signOn.includes(u));
  console.log(madeUp.length ? `Logins still on made-up addresses (removed, with their past answers):` : "No logins are left on made-up addresses.");
  if (madeUp.length) console.table(madeUp.map((u) => ({ username: byId.get(u.id)?.username || "(no profile)", role: byId.get(u.id)?.role || "", email: u.email })));
  console.log(`${real.length} login${real.length === 1 ? "" : "s"} with a real email address keep everything; each gets a new password nobody is told, so only Cloudflare sign-in works for them.`);
  if (signOn.length) console.log(`${signOn.length} login${signOn.length === 1 ? "" : "s"} made by Cloudflare sign-on keep everything too, and get a new password nobody is told.`);
  if (!apply) { console.log("\nNothing changed. Run again with --apply to do this."); return; }
  for (const u of madeUp) { const { error: e } = await sb.auth.admin.deleteUser(u.id); if (e) throw e; }
  for (const u of [...real, ...signOn]) { const { error: e } = await sb.auth.admin.updateUserById(u.id, { password: randomBytes(48).toString("base64url") }); if (e) throw e; }
  console.log(`\nDone: removed ${madeUp.length}, new unknown password for ${real.length + signOn.length}.`);
  console.log("A browser already signed in with a password stays signed in until it signs out. To end every such session now, run this once in the Supabase SQL editor (people signed in through Cloudflare are signed in again by themselves):\n  delete from auth.sessions;");
}

/** How far the move to addresses no mailbox receives has got. Usernames only, never an address. */
async function moves() {
  const { data: profiles, error } = await sb.from("profiles").select("id,username,role");
  if (error) throw error;
  const byId = new Map((profiles || []).map((p) => [p.id, p]));
  const users = (await allUsers()).filter((u) => u.email);
  const moved = users.filter(isSignOn).length;
  const left = users.filter((u) => !(u.email || "").toLowerCase().endsWith("@" + domain));
  console.log(`${moved} login${moved === 1 ? " is" : "s are"} under an address no mailbox receives (made or moved by Cloudflare sign-on).`);
  if (!left.length) { console.log("No login still signs in under its own email address. The move is complete."); return; }
  console.log(`${left.length} login${left.length === 1 ? " still signs in under its own email address" : "s still sign in under their own email address"}. Each moves at that person's next sign-in through Cloudflare; ask them to open the site:`);
  console.table(left.map((u) => ({ username: byId.get(u.id)?.username || "(no profile yet)", role: byId.get(u.id)?.role || "" })));
}

function show(rows) {
  console.table(rows.map((r) => ({ username: r.username, role: r.role, name: r.name, password: r.password ?? r.note ?? "" })));
  if (rows.some((r) => r.password)) console.log("\nSend each password privately. They can change it after signing in (Change password).");
}

const [cmd, ...args] = process.argv.slice(2);
try {
  if (cmd === "seed") {
    const out = [];
    for (const s of SEED) out.push(await add(s.username, s.role, s.name));
    show(out);
  } else if (cmd === "add") {
    show([await add(args[0], args[1], args[2])]);
  } else if (cmd === "reset") {
    show([await reset(args[0])]);
  } else if (cmd === "remove") {
    await remove(args[0]);
  } else if (cmd === "list") {
    const { data, error } = await sb.from("profiles").select("username,display_name,role,created_at").order("role").order("username");
    if (error) throw error;
    console.table(data.map((p) => ({ username: p.username, name: p.display_name, role: p.role, created: p.created_at.slice(0, 10) })));
  } else if (cmd === "link") {
    await link(args[0], args[1]);
  } else if (cmd === "retire-passwords") {
    await retirePasswords(args.includes("--apply"));
  } else if (cmd === "moves") {
    await moves();
  } else {
    console.log("Usage: node scripts/logins.mjs seed | add <username> <corpdev|reader> \"<Name>\" | reset <username> | remove <username> | list | link <username> <email> | retire-passwords [--apply] | moves");
    process.exit(cmd ? 1 : 0);
  }
} catch (e) {
  console.error(e.message || e);
  process.exit(1);
}
