// Claude for SNL lookup. A user asks in plain English; Claude uses the filing search, filing documents and
// statutory data as tools and answers with sources and a comparison table (see ../_shared/chat.ts).
// Any signed-in login may call it. Claude sees only the question and S&P's results, never the company's deal data.
//
// An answer runs as a background task and writes its progress and result to public.snl_jobs; the page polls
// that row. Supabase stops a function call after 150 seconds (free plan) or 400 seconds (paid), background
// task included, so a long answer runs in slices: "ask" starts it, and the page calls "continue" when the row
// says "paused" or has gone quiet.
//
// Secrets: ANTHROPIC_API_KEY, plus the S&P and Snowflake secrets the other two functions use.
// Optional: CLAUDE_MODEL (default claude-opus-5-5), CHAT_SLICE_SECONDS (default 110; set 360 on a paid
// Supabase plan), CLAUDE_EFFORT (how deeply Claude thinks: high, medium or low; default high), CHAT_DAILY_LIMIT (questions each login may start in a UTC day; default 40, 0 for no limit),
// ALLOWED_ORIGIN.
// Deploy: supabase functions deploy snl-chat --no-verify-jwt
//
// POST /functions/v1/snl-chat
//   {"action": "ask", "question": "...", "history": [{"question", "answer"}], "screen": {...}}  -> 202 {jobId}
//     screen is optional: the filings search or statutory query the user has in front of them, so Claude can
//     open the same data ({view: "filings", search, total, companies} or {view: "statutory", query, companies})
//   {"action": "continue", "jobId": "..."}                                     -> 202 {jobId, resumed}
//   {"action": "status"}  -> 200 {configured, askedToday, dailyLimit, costToday, resetsAt}: the caller's questions
//     since midnight UTC, the daily limit (null for none) and what today's finished answers cost in US dollars
//   "ask" at the daily limit answers 429 {error: "daily_limit", message, askedToday, dailyLimit, resetsAt}.
//   {"action": "library_save" | "library_update" | "library_remove", ...}: the team library (../_shared/library.ts).
//     These copy answers already made and cost nothing, so they work whether or not Claude is connected.

import { adminClient, type Env, type Json, readBody, sleep, type WhoIs, whoIs, withCors } from "../_shared/http.ts";
import { type Db, supabaseDb } from "../_shared/db.ts";
import { type ChatCtx, clearOld, deleteFiles, fileIdsOf, LIMITS, makeClient, newState, runJob, screenNote, type Turn } from "../_shared/chat.ts";
import type { Gate } from "../_shared/spgmi.ts";
import { libraryAction } from "../_shared/library.ts";
import { savedSetsNote } from "../_shared/filings.ts";

export type Deps = {
  env: Env; fetch: typeof fetch; anthropicFetch?: typeof fetch; now?: () => number; whoIs?: WhoIs; db?: Db; gate?: Gate;
  sleep?: (ms: number) => Promise<void>;
  /** Keeps the function call alive until the work finishes. Tests pass their own to wait for it. */
  background?: (work: Promise<unknown>) => void;
  /** Stops a reply that runs past this call's time (setTimeout unless a test gives one on its own clock). */
  timer?: ChatCtx["timer"];
};

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

export const CLAUDE_NOT_CONFIGURED = "Claude isn't connected yet. The owner sets ANTHROPIC_API_KEY on Supabase (README, step 6).";
const MAX_QUESTION = 4000, MAX_HISTORY = 6, MAX_ANSWER = 20_000;
const QUIET_MS = 45_000;          // a "running" answer with no heartbeat for this long has lost its function call
const BUSY_MS = 10 * 60_000;      // a login's unfinished answer blocks a new one for this long after it last showed life

export function handle(req: Request, deps: Deps): Promise<Response> {
  return withCors(req, deps.env, "The chat function", (json) => serve(req, deps, json));
}

function sliceMs(env: Env): number {
  const s = Number(env("CHAT_SLICE_SECONDS"));
  return (Number.isFinite(s) && s >= 20 && s <= 380 ? s : 110) * 1000;
}

// ---------- the daily limit on questions ----------

export const DEFAULT_DAILY_LIMIT = 40;

/** Questions each login may start in a UTC day (CHAT_DAILY_LIMIT, a whole number), or null for no limit (0).
    Anything that isn't a whole number gives the default. */
export function dailyLimit(env: Env): number | null {
  const raw = (env("CHAT_DAILY_LIMIT") ?? "").trim();
  const n = /^\d{1,6}$/.test(raw) ? Number(raw) : DEFAULT_DAILY_LIMIT;
  return n === 0 ? null : n;
}

/** Midnight UTC at the start of today, and the next one, when the count starts again. */
function utcDay(now: number): { start: string; resetsAt: string } {
  const d = new Date(now), start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return { start: new Date(start).toISOString(), resetsAt: new Date(start + 86_400_000).toISOString() };
}

export function dailyLimitMessage(asked: number, limit: number, now: number): string {
  const hours = (Date.parse(utcDay(now).resetsAt) - now) / 3_600_000, h = Math.round(hours);
  const when = hours < 1 ? "in less than an hour" : `in about ${h} ${h === 1 ? "hour" : "hours"}`;
  return `You've asked ${asked.toLocaleString("en-US")} ${asked === 1 ? "question" : "questions"} today, and the limit is ${limit.toLocaleString("en-US")} a day for each login. `
    + `You can ask again after midnight UTC, ${when}. The site owner can change the limit.`;
}

/** The caller's day so far: questions started, the limit, and what the finished answers cost (null when none of
    them can be priced). */
async function dayStatus(db: Db, env: Env, owner: string, now: number) {
  const day = utcDay(now);
  const [askedToday, usages] = await Promise.all([db.countJobsSince(owner, day.start), db.usageSince(owner, day.start)]);
  const costs = usages.map((u) => u.costUsd).filter((c): c is number => typeof c === "number" && Number.isFinite(c));
  return { configured: true, askedToday, dailyLimit: dailyLimit(env), costToday: costs.length ? Math.round(costs.reduce((a, b) => a + b, 0) * 100) / 100 : null, resetsAt: day.resetsAt };
}

async function serve(req: Request, deps: Deps, json: Json): Promise<Response> {
  const who = await (deps.whoIs ?? whoIs(deps.env))(req);
  if (!who) return json(401, { error: "signin", message: "Sign in again." });
  const body = await readBody(req);
  if (!body) return json(400, { error: "bad", message: "Send a JSON body with an action." });
  if (typeof body.action === "string" && body.action.startsWith("library_")) {
    const libDb = deps.db ?? (() => { const a = adminClient(deps.env); return a ? supabaseDb(a, deps.now ?? Date.now) : null; })();
    if (!libDb) return json(500, { error: "server", message: "The function can't reach its database. It must run inside Supabase." });
    const out = await libraryAction(body, who, libDb, json);
    if (out) return out;
  }
  // Before Claude is connected nobody can ask, so there is nothing to count.
  if (body.action === "status" && !deps.env("ANTHROPIC_API_KEY")) return json(200, { configured: false, askedToday: null, dailyLimit: dailyLimit(deps.env), costToday: null, resetsAt: null });
  if (!deps.env("ANTHROPIC_API_KEY")) return json(503, { error: "not_configured", message: CLAUDE_NOT_CONFIGURED });

  const nowFn = deps.now ?? Date.now;
  const admin = deps.db ? null : adminClient(deps.env);
  const db = deps.db ?? (admin ? supabaseDb(admin, nowFn) : null);
  if (!db) return json(500, { error: "server", message: "The function can't reach its database. It must run inside Supabase." });
  const ctx: ChatCtx = { db, env: deps.env, fetch: deps.fetch, anthropicFetch: deps.anthropicFetch, gate: deps.gate, now: nowFn, sleep: deps.sleep ?? sleep, sliceMs: sliceMs(deps.env), timer: deps.timer };
  const background = deps.background ?? ((work) => { if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(work); });
  const run = (work: Promise<unknown>) => background(work.catch((e) => console.error(e)));

  if (body.action === "ask") {
    const question = typeof body.question === "string" ? body.question.trim() : "";
    if (!question || question.length > MAX_QUESTION) return json(400, { error: "bad", message: `Type a question of up to ${MAX_QUESTION.toLocaleString("en-US")} characters.` });
    const history = body.history === undefined ? [] : body.history;
    if (!Array.isArray(history) || history.length > MAX_HISTORY || history.some((t) => !t || typeof t.question !== "string" || typeof t.answer !== "string"
        || !t.question.trim() || !t.answer.trim() || t.question.length > MAX_QUESTION || t.answer.length > MAX_ANSWER))
      return json(400, { error: "bad", message: "This conversation is too long to continue. Start a new conversation." });
    const turns: Turn[] = history.map((t) => ({ question: t.question.trim(), answer: t.answer.trim() }));

    // One answer at a time for each login, so one person can't use up the hour's S&P requests or run up the bill.
    const going = await db.activeJob(who.id, new Date(nowFn() - BUSY_MS).toISOString());
    if (going) return json(409, { error: "busy", message: "You already have an answer in progress. Wait for it to finish, then ask again. If you closed its tab, you can ask again in ten minutes.", jobId: going });
    // A daily limit for each login keeps the Anthropic bill in check. Checked before the job exists, so a refused
    // question is never counted.
    const limit = dailyLimit(deps.env);
    if (limit !== null) {
      const day = utcDay(nowFn()), asked = await db.countJobsSince(who.id, day.start);
      if (asked >= limit) return json(429, { error: "daily_limit", message: dailyLimitMessage(asked, limit, nowFn()), askedToday: asked, dailyLimit: limit, resetsAt: day.resetsAt });
    }
    const jobId = await db.createJob(who.id, question);
    if (!jobId) return json(500, { error: "server", message: "The answer couldn't be started. Try again." });
    // What is on the user's screen is passed on only if it passes the same checks as a search or a query.
    const today = new Date(nowFn()).toISOString().slice(0, 10);
    // and the names of the team's saved carrier sets, so a market question can use one instead of a guessed list
    const setsNote = await savedSetsNote(db);
    await db.putJobState(jobId, newState(question, turns, today, [screenNote(body.screen, today), setsNote].filter(Boolean).join("\n\n") || null) as unknown as Record<string, unknown>);
    run((async () => {
      await clearOld(db, ctx);
      if (await db.claimJob(jobId, ["queued"])) await runJob(jobId, ctx);
    })());
    return json(202, { jobId });
  }

  if (body.action === "continue") {
    const jobId = typeof body.jobId === "string" && /^[0-9a-f-]{8,64}$/i.test(body.jobId) ? body.jobId : null;
    const job = jobId ? await db.getJob(jobId) : null;
    if (!job || job.owner !== who.id) return json(404, { error: "not_found", message: "That answer wasn't found. Ask the question again." });
    if (job.status === "done" || job.status === "error") return json(202, { jobId: job.id, resumed: false });
    // Only one caller wins the claim, so two tabs can't run the same answer twice.
    const claimed = job.status === "paused" ? await db.claimJob(job.id, ["paused"]) : await db.claimJob(job.id, ["running", "queued"], QUIET_MS);
    if (!claimed) return json(202, { jobId: job.id, resumed: false });
    if (job.segments + 1 >= LIMITS.segments) {
      await db.updateJob(job.id, { status: "error", error: "This answer needed more time than one question is allowed. Ask a narrower question, for example fewer companies or fewer documents." });
      run(clearOne(db, ctx, job.id));
      return json(202, { jobId: job.id, resumed: false });
    }
    await db.updateJob(job.id, { segments: job.segments + 1 });
    // The heartbeat from before the claim says how long a step that died had run (chat.ts, a step that takes too long).
    run(runJob(job.id, ctx, { heartbeatAt: job.heartbeat_at }));
    return json(202, { jobId: job.id, resumed: true });
  }

  if (body.action === "status") return json(200, await dayStatus(db, deps.env, who.id, nowFn()));

  return json(400, { error: "bad", message: "Unknown action. Use ask or continue." });
}

/** Deletes an abandoned answer's uploaded documents and its saved place. */
async function clearOne(db: Db, ctx: ChatCtx, jobId: string): Promise<void> {
  const ids = fileIdsOf(await db.getJobState(jobId));
  if (ids.length) await deleteFiles(makeClient(ctx), ids);
  await db.dropJobState(jobId);
}

// Tests import handle() with this flag set; in Supabase the server always starts.
if (!(globalThis as { __SNL_TEST__?: boolean }).__SNL_TEST__) {
  Deno.serve((req) => handle(req, { env: (k) => Deno.env.get(k), fetch }));
}
