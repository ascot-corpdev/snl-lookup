// A step of an Ask Claude answer that takes too long. Every reply is stopped by a timer while the function call can
// still save its place; the answer pauses and the next attempt at that step is lighter (effort high, then medium, then
// low, with a note to Claude once per step down) instead of identical; a function call that died without the timer is
// told apart as a time-out or an early stop from its heartbeat; and when a step fails three times the message says
// what happened. The fake Anthropic's slow replies run on the test's clock. Made-up filings and fake services only.
(globalThis as any).__SNL_TEST__ = true;
const chat = await import(new URL("../../supabase/functions/snl-chat/index.ts", import.meta.url).href);
const C = await import(new URL("../../supabase/functions/_shared/chat.ts", import.meta.url).href);
const { forgetTokens } = await import(new URL("../../supabase/functions/_shared/spgmi.ts", import.meta.url).href);
import { checks, digestTables, documentsIn, env, fakeAnthropic, fakeClock, fakeSpgmi, fakeTimers, memoryDb, PDF, type Reply, req, say, type SlowReply, thinking, toolResults, toolUse } from "./helpers/fakes.ts";
import { finish } from "./helpers/more.ts";

const { ok, done } = checks();
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const SECRETS = { SPGMI_API_USERNAME: "api-user", SPGMI_API_PASSWORD: "api-pass", ANTHROPIC_API_KEY: "test-anthropic-key" };
const DOCS = { "70000001": { bytes: PDF("Homeowner Program. Policy form CHO 30 01 (06 25)."), name: "CALL-134000001.pdf" } };
const NO_TABLE: Reply = { content: [say(JSON.stringify({ needs_table: false, title: "", columns: [], rows: [], notes: [] }))] };
const SEARCH = (id = "s1") => toolUse(id, "search_filings", { company_ids: [9100001, 9100002, 9100003, 9200001], institution_ids: [], states: ["FL"], from: "2021-11-13", to: "2026-11-13", type_of_insurance_ids: [], filing_type_ids: [] });
const READ = (id: string, documentId: number) => toolUse(id, "read_filing_document", { document_id: documentId, filing_version_id: null });
const QUESTION = "Which Calloway zebra-quartz forms changed in Florida?";   // words that must never reach a log line
const SLOW = (ms: number | null, started?: "text" | "thinking" | "tool_use", text?: string): SlowReply => ({ slow: { ms, started, text } });
const TIMES_UP = 200_000;   // longer than any reply is allowed
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(cond: () => boolean, what: string) { for (let i = 0; i < 2000 && !cond(); i++) await tick(); if (!cond()) throw new Error(`never happened: ${what}`); }

// Everything the code under test logs, kept here (and not printed) so the log lines can be checked.
const LOGS: string[] = [];
console.error = (...a: unknown[]) => { LOGS.push(a.map(String).join(" ")); };

type Script = Parameters<typeof fakeAnthropic>[0];
function world(script: Script, o: { digests?: boolean } = {}) {
  forgetTokens();
  const clock = fakeClock(), db: any = memoryDb(clock), timers = fakeTimers(clock);
  if (o.digests) Object.assign(db, digestTables(clock));
  const sp = fakeSpgmi(clock, { documents: DOCS }), claude = fakeAnthropic(script, { advance: timers.advance });
  const pending: Promise<unknown>[] = [], from = LOGS.length;
  const deps = { env: env(SECRETS), fetch: sp.fetch, anthropicFetch: claude.fetch, now: clock.fn, whoIs: async () => ({ id: "login-slow", role: "corpdev" }), db, sleep: clock.sleep,
    background: (p: Promise<unknown>) => { pending.push(p); }, timer: timers.set };
  const logged = <T>(work: () => Promise<T>): Promise<T> => work();
  const settle = async () => { while (pending.length) await pending.shift(); };
  const post = async (body: unknown) => { const res: Response = await chat.handle(req("snl-chat", body), deps); return res.json(); };
  const ask = () => logged(async () => { const b = await post({ action: "ask", question: QUESTION }); await settle(); return b.jobId as string; });
  const cont = (jobId: string) => logged(async () => { const b = await post({ action: "continue", jobId }); await settle(); return b; });
  return { clock, db, sp, claude, timers, pending, get logs() { return LOGS.slice(from); }, post, ask, cont, logged, job: (id: string) => db.jobs.get(id), st: (id: string) => db.states.get(id)?.state as any,
    answers: () => claude.calls.filter((c) => c.body.tools) };
}
const notes = (body: any) => body.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : [])).filter((b: any) => b.type === "text" && b.text === C.LIGHTER_NOTE).length;

// ---------- a reply that fits is untouched ----------
{
  const w = world([{ slow: { ms: 60_000, reply: { content: [say("Calloway filed one form.")] } } }, NO_TABLE]);
  const id = await w.ask();
  const body = w.answers()[0].body;
  ok("a reply that fits in its time comes back as before and the answer finishes", w.job(id).status === "done" && (w.job(id).result as any).answer[0].text === "Calloway filed one form.", w.job(id));
  ok("its request is the same as before: effort high and no note", body.output_config.effort === "high" && notes(body) === 0 && same(Object.keys(body.output_config), ["effort"]), body.output_config);
  ok("no limit note about effort, and the timer was cleared", same((w.job(id).result as any).caps, []) && w.timers.pending() === 0, { caps: (w.job(id).result as any).caps, timers: w.timers.pending() });
  ok("no slow-step log line", !w.logs.some((l) => l.startsWith("slow step:")), w.logs);
}

// ---------- time-outs: mid-slice, then three full ones ----------
{
  const seen: Record<string, any> = {};
  const w = world([
    { content: [SEARCH("s1")] },
    (body) => { seen.mid = structuredClone(body); return SLOW(TIMES_UP, "text", "Calloway filed"); },                  // the second reply of the call
    (body) => { seen.retry = structuredClone(body); return SLOW(TIMES_UP, "thinking"); },                              // the first of the next call
    (body) => { seen.medium = structuredClone(body); return SLOW(TIMES_UP, "tool_use"); },
    (body) => { seen.low = structuredClone(body); return SLOW(TIMES_UP, "text", "Partly"); },
  ]);
  const id = await w.ask();
  const searches = w.sp.calls("/api/v1/search").length;
  ok("a reply that wasn't the first of its call and outlasts the time is stopped, and the call returns with the answer paused", w.job(id).status === "paused" && w.claude.calls.length === 2 && w.pending.length === 0, w.job(id).status);
  let st = w.st(id);
  ok("it isn't counted against the step and nothing is lowered", st.tries === 0 && st.effort === undefined && st.reply === undefined && notes({ messages: st.messages }) === 0, { tries: st.tries, effort: st.effort });
  ok("what is known about it is recorded", same(st.slow.map((r: any) => [r.kind, r.full, r.counted, r.attempt, r.effort, r.started, r.textChars]), [["time", false, false, 1, "high", "text", "Calloway filed".length]]) && st.slow[0].ranMs === st.slow[0].allowMs && st.slow[0].allowMs < 130_000, st.slow);
  ok("progress says the answer carries on, and the half-written text isn't left showing", w.job(id).progress.at(-1).text === "Saved progress. Carrying on." && w.job(id).partial === "", w.job(id).progress.at(-1));
  ok("nothing is lost: the search and its results stay in the saved place", st.messages.length === 3 && Object.keys(toolResults({ messages: st.messages })).join() === "s1");

  await w.cont(id);
  ok("the next call tries the same request again, unchanged", same(seen.retry.messages, seen.mid.messages) && seen.retry.output_config.effort === "high" && notes(seen.retry) === 0);
  st = w.st(id);
  ok("a first reply that outlasts its whole allowance is stopped by the timer and the answer pauses", w.job(id).status === "paused" && w.claude.calls.length === 3, w.job(id).status);
  ok("the pause says, in plain words, that the step is tried again in a lighter way", w.job(id).progress.at(-1).text === "Claude's reply was taking too long for one step. Trying again in a lighter way." && C.LIGHTER_STEP === w.job(id).progress.at(-1).text);
  ok("the record says how long it ran, what it had, that it was still thinking, and which attempt", same(st.slow.at(-1), { kind: "time", ranMs: 130_000, allowMs: 130_000, attempt: 1, effort: "high", full: true, counted: true, started: "thinking", textChars: 0 }), st.slow.at(-1));
  ok("effort steps down to medium and is saved", st.effort === "medium" && st.tries === 1);

  await w.cont(id);
  const last = seen.medium.messages.at(-1).content;
  ok("the next attempt sends effort medium", seen.medium.output_config.effort === "medium", seen.medium.output_config);
  ok("and the note to Claude, exactly once, after the tool results", notes(seen.medium) === 1 && last.at(-1).type === "text" && last.at(-1).text === C.LIGHTER_NOTE && last[0].type === "tool_result" && last.findIndex((b: any) => b.type === "text") === last.length - 1, last.map((b: any) => b.type));
  ok("the note is plain words from the app, not a system message", seen.medium.messages.every((m: any) => m.role === "user" || m.role === "assistant") && /^Note from the app: /.test(C.LIGHTER_NOTE) && !/\u2014/.test(C.LIGHTER_NOTE));
  ok("the system prompt and tools are unchanged", same(seen.medium.system, seen.retry.system) && same(seen.medium.tools, seen.retry.tools));
  ok("a reply stopped while writing a tool call runs no lookup", w.sp.calls("/api/v1/search").length === searches && w.sp.calls("/api/v1/download").length === 0);
  st = w.st(id);
  ok("a second time-out steps down to low", st.effort === "low" && st.tries === 2 && st.slow.at(-1).started === "tool" && st.slow.at(-1).effort === "medium" && st.slow.at(-1).attempt === 2, st.slow.at(-1));

  await w.cont(id);
  ok("the third attempt sends effort low, with one note for each step down", seen.low.output_config.effort === "low" && notes(seen.low) === 2, { effort: seen.low.output_config.effort, notes: notes(seen.low) });
  const err = w.job(id).error;
  ok("a third time-out ends the answer with the time message and the real numbers", w.job(id).status === "error" && err === "Claude's reply for one step was still being written after 130 seconds, three times, the last at low effort. That is longer than Supabase lets one function call run on this plan. Ask a narrower question (fewer companies, years, figures or documents), or ask for a shorter answer. A paid Supabase plan allows longer steps (README, Supabase limits).", err);
  ok("the message has no em dash", !/\u2014/.test(err));
  ok("the search was never run again", w.sp.calls("/api/v1/search").length === searches);
  ok("its saved place is cleared", !w.db.states.has(id));
  const lines = w.logs.filter((l) => l.startsWith("slow step:"));
  ok("one log line for each reply that ran out of time, with the numbers", lines.length === 4 && lines.every((l) => /after \d+ s of \d+ s allowed; attempt \d; effort (high|medium|low)/.test(l)) && /attempt 1; effort high; part of a call; not counted; writing: text, 14 characters/.test(lines[0]), lines);
  ok("no log line holds the question or anything Claude wrote", !w.logs.some((l) => /zebra-quartz|Calloway|Partly/.test(l)), w.logs);
}

// ---------- later steps keep the lowered effort; usage; the limit note; the table and the summaries ----------
{
  const seen: Record<string, any> = {};
  const w = world([
    SLOW(TIMES_UP, "text", "Starting"),
    (body) => { seen.a = structuredClone(body); return { content: [thinking(), SEARCH("s1")] }; },
    (body) => { seen.b = structuredClone(body); return { content: [READ("r1", 70000001)] }; },
    (body) => { seen.c = structuredClone(body); return { content: [say("Calloway uses CHO 30 01.")] }; },
    (body) => { seen.table = body; return NO_TABLE; },
    (body) => { seen.digest = body; return { content: [say("{\"digests\": []}")] }; },
  ], { digests: true });
  const id = await w.ask();
  ok("a first reply of an answer that times out pauses it", w.job(id).status === "paused" && w.st(id).effort === "medium");
  await w.cont(id);
  const job = w.job(id), res = job.result as any;
  ok("the answer then finishes", job.status === "done" && res.answer[0].text === "Calloway uses CHO 30 01.", job.error);
  ok("every later step keeps effort medium", [seen.a, seen.b, seen.c].every((b) => b.output_config.effort === "medium"), [seen.a, seen.b, seen.c].map((b) => b.output_config.effort));
  ok("the note is sent once and not repeated on later steps", [seen.a, seen.b, seen.c].every((b) => notes(b) === 1));
  ok("later requests carry the note at the same place, so the cached conversation holds", same(seen.b.messages.slice(0, 1), seen.a.messages) && same(seen.c.messages.slice(0, 3), seen.b.messages), seen.b.messages.length);
  ok("the answer carries the limit note about lower effort, in plain words", res.caps.includes("One step took too long, so this answer was finished with Claude thinking less deeply (medium effort).") && C.lighterCap("low") === "One step took too long, so this answer was finished with Claude thinking less deeply (low effort).", res.caps);
  ok("the table request is as before (effort medium, no tools)", seen.table.output_config.effort === "medium" && seen.table.tools === undefined && seen.table.output_config.format?.type === "json_schema");
  ok("the summaries after the answer use the answer's own effort, so they read its cache", seen.digest && seen.digest.output_config.effort === "medium" && same(seen.digest.tools, seen.c.tools), seen.digest?.output_config);
  const u = res.usage, byModel = Object.values(u.byModel as Record<string, any>);
  // the stopped reply reported its input (1,000 tokens at message_start) and no output; the five finished requests (three
  // steps, the table and the summaries) 1,000 in and 200 out each
  ok("usage counts what the stopped reply reported plus every finished request", u.inputTokens === 6000 && u.outputTokens === 1000, u);
  ok("the tokens by model add up to the totals", byModel.reduce((n, m) => n + m.uncachedInputTokens + m.cacheWriteTokens + m.cacheReadTokens, 0) === u.inputTokens && byModel.reduce((n, m) => n + m.outputTokens, 0) === u.outputTokens, u);
  ok("the cost shows as n/d, because a stopped reply's output can't be counted (as for the summaries)", u.costUsd === null, u.costUsd);
  ok("the file read is deleted at the end", same(w.claude.deleted, ["file_test1"]));
}

// ---------- a call that dies without the timer ----------
async function dies(beats: number[]) {
  const seen: any[] = [], n = beats.length;
  const w = world(Array.from({ length: n }, () => (body: any) => { seen.push(structuredClone(body)); return SLOW(null, "thinking"); }));
  const r = await w.post({ action: "ask", question: QUESTION });
  const id = r.jobId as string;
  for (let i = 1; i <= n; i++) {
    await until(() => w.claude.calls.length === i, `reply ${i}`);
    w.pending.length = 0;     // that function call is gone: it never comes back
    w.timers.clear();          // and its timer went with it
    const at = w.st(id).reply.at;
    w.job(id).heartbeat_at = new Date(at + beats[i - 1]).toISOString();
    w.clock.now = at + beats[i - 1] + 46_000;
    if (i < n) await w.logged(() => w.post({ action: "continue", jobId: id }));
    else await w.cont(id);
  }
  return { w, id, seen };
}
{
  const { w, id, seen } = await dies([40_000, 40_000, 40_000]);
  ok("a call that died early is tried again with the lighter request", seen[1].output_config.effort === "medium" && notes(seen[1]) === 1 && seen[2].output_config.effort === "low" && notes(seen[2]) === 2, seen.map((b) => b.output_config.effort));
  ok("the pick-up says the answer was stopped part way, not that it took too long", w.job(id).progress.some((s: any) => s.text === C.STOPPED_STEP) && !w.job(id).progress.some((s: any) => s.text === C.LIGHTER_STEP));
  ok("after three early stops the message says it wasn't the time limit", w.job(id).status === "error" && w.job(id).error === "Supabase stopped this answer 40 seconds into a step, three times. That is not the time limit: it points to its processing or memory limit (README, Supabase limits). Ask a narrower question; if it keeps happening, tell the site owner, with the time.", w.job(id).error);
  const lines = w.logs.filter((l) => l.startsWith("slow step:"));
  ok("each early stop is logged as one, with how long it ran", lines.length === 3 && lines.every((l) => /call died early after 40 s of 1(28|30) s allowed/.test(l)) && /attempt 3; effort low/.test(lines[2]) && !w.logs.some((l) => /zebra-quartz/.test(l)), lines);
}
{
  const { w, id } = await dies([125_000, 125_000, 128_000]);
  const lines = w.logs.filter((l) => l.startsWith("slow step:"));
  ok("a call that died near its allowance is recorded and logged as a time-out, counted", lines.length === 3 && lines.every((l) => /^slow step: call died near the time limit after 12[58] s of 1(28|30) s allowed; attempt \d; effort \w+; whole call; counted; writing: unknown$/.test(l)), lines);
  ok("and told as one, with the lighter request", w.job(id).progress.filter((s: any) => s.text === C.LIGHTER_STEP).length === 2);
  ok("three deaths near the limit end with the time message", w.job(id).status === "error" && /^Claude's reply for one step was still being written after between 125 and 128 seconds, three times, the last at low effort\. That is longer than Supabase lets one function call run on this plan\./.test(w.job(id).error), w.job(id).error);
}
{
  // mixed: one time-out, then two early stops
  const st = { tries: 3, slow: [
    { kind: "time", ranMs: 130_000, allowMs: 130_000, attempt: 1, effort: "high", full: true, counted: true, started: "thinking", textChars: 0 },
    { kind: "time", ranMs: 70_000, allowMs: 70_000, attempt: 2, effort: "medium", full: false, counted: false, started: "text", textChars: 4 },
    { kind: "early", ranMs: 31_000, allowMs: 130_000, attempt: 2, effort: "medium", full: true, counted: true, started: "unknown", textChars: null },
    { kind: "early", ranMs: 31_400, allowMs: 130_000, attempt: 3, effort: "low", full: true, counted: true, started: "unknown", textChars: null }] };
  const m = C.slowStepMessage(st);
  ok("a mix of time-outs and early stops says both, counting only attempts that counted", m === "One step of this answer stopped three times: once Claude's reply was still being written when the time Supabase allows one function call ran out (after 130 seconds), and twice Supabase stopped it 31 seconds in, which points to its processing or memory limit. Ask a narrower question (fewer companies, years, figures or documents), or ask for a shorter answer (README, Supabase limits). If it keeps happening, tell the site owner, with the time.", m);
  ok("with nothing recorded the old message is used", C.slowStepMessage({ tries: 3 }) === C.TOO_SLOW);
}
{
  // a reply that had only part of a call and died near its limit is tried again unchanged and not counted
  const seen: any[] = [];
  const w = world([{ content: [SEARCH("s1")] }, (body: any) => { seen.push(structuredClone(body)); return SLOW(null, "thinking"); }, (body: any) => { seen.push(structuredClone(body)); return { content: [say("Done.")] }; }, NO_TABLE]);
  const r = await w.post({ action: "ask", question: QUESTION });
  const id = r.jobId as string;
  await until(() => w.claude.calls.length === 2, "the second reply");
  w.pending.length = 0; w.timers.clear();
  const rep = w.st(id).reply;
  ok("a reply that isn't the first of its call is saved as having part of the call", rep.full === false && rep.allowMs < 130_000, rep);
  w.job(id).heartbeat_at = new Date(rep.at + rep.allowMs - 5_000).toISOString();
  w.clock.now = Date.parse(w.job(id).heartbeat_at) + 46_000;
  const searches = w.sp.calls("/api/v1/search").length;
  await w.cont(id);
  ok("it is tried again unchanged, not counted, and the answer finishes at high effort", w.job(id).status === "done" && same(seen[1].messages, seen[0].messages) && seen[1].output_config.effort === "high" && same((w.job(id).result as any).caps, []), { status: w.job(id).status, error: w.job(id).error });
  ok("the search it followed is not run again", w.sp.calls("/api/v1/search").length === searches);
}
{
  // the table phase: a table that never comes back is still tried twice, as before, without a timer
  let hangs = 0;
  const w = world([{ content: [say("The finished answer.")] }, () => { hangs++; return SLOW(null); }, () => { hangs++; return SLOW(null); }]);
  const r = await w.post({ action: "ask", question: QUESTION });
  const id = r.jobId as string;
  await until(() => hangs === 1, "the first table request");
  ok("no timer is set on the table request", w.timers.pending() === 0);
  w.pending.length = 0;
  w.clock.now += 46_000;
  await w.post({ action: "continue", jobId: id });
  await until(() => hangs === 2, "the second table request");
  w.pending.length = 0;
  w.clock.now += 46_000;
  await w.cont(id);
  ok("after two tries the answer finishes without a table, as before", w.job(id).status === "done" && same((w.job(id).result as any).caps, ["The comparison table couldn't be built. The answer above is complete."]), w.job(id));
}

finish(done);
