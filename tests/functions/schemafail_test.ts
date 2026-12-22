// What newer Claude models do differently, and how the site copes:
//   - a reply can stop because it never fitted the shape or strict tools asked for. It is billed but cut short, so
//     nothing in it is shown, run or kept; the same thing is asked for once more without the constraint;
//   - Claude's thinking is only accepted back with the exact tools it was written under, so when an answer turns
//     strict tools off part way through, the thinking from its earlier steps is taken out;
//   - CLAUDE_EFFORT sets the effort an answer starts at.
// Made-up companies and a stand-in for Anthropic's API throughout; nothing real is called.
(globalThis as any).__SNL_TEST__ = true;
const P = await import(new URL("../../supabase/functions/_shared/profile.ts", import.meta.url).href);
const D = await import(new URL("../../supabase/functions/_shared/digest.ts", import.meta.url).href);
const C = await import(new URL("../../supabase/functions/_shared/chat.ts", import.meta.url).href);
const chat = await import(new URL("../../supabase/functions/snl-chat/index.ts", import.meta.url).href);
const { forgetTokens } = await import(new URL("../../supabase/functions/_shared/spgmi.ts", import.meta.url).href);
import { PDFDocument } from "npm:pdf-lib@1.17.1";
import { checks, env, fakeAnthropic, fakeClock, fakeSpgmi, memoryDb, type Reply, req, say, thinking, toolUse } from "./helpers/fakes.ts";
import { goodRaw } from "./helpers/digests.ts";

const { ok, done } = checks();
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const quiet = async <T>(work: () => Promise<T>): Promise<T> => { const keep = console.error; console.error = () => {}; try { return await work(); } finally { console.error = keep; } };
const FAILED = "schema_enforcement_failed";
const refuse = (): Reply => ({ error: { status: 400, type: "invalid_request_error", message: "The compiled grammar is too large." } });
const formatOf = (body: any) => body.output_config?.format;
const kinds = (body: any) => body.messages.filter((m: any) => m.role === "assistant" && Array.isArray(m.content)).flatMap((m: any) => m.content.map((b: any) => b.type));
const NO_TABLE: Reply = { content: [say(JSON.stringify({ needs_table: false, title: "", columns: [], rows: [], notes: [] }))] };
const LOOK = (id: string) => toolUse(id, "query_statutory", { kind: "company", naic_codes: ["10001"], from_year: 2021, to_year: 2025, fields: ["surplus"] });

function world(script: Parameters<typeof fakeAnthropic>[0], secrets: Record<string, string> = {}) {
  forgetTokens();
  const clock = fakeClock(), db = memoryDb(clock), sp = fakeSpgmi(clock), claude = fakeAnthropic(script);
  const pending: Promise<unknown>[] = [];
  const deps = { env: env({ SPGMI_API_USERNAME: "api-user", SPGMI_API_PASSWORD: "api-pass", ANTHROPIC_API_KEY: "test-anthropic-key", ...secrets }), fetch: sp.fetch, anthropicFetch: claude.fetch, now: clock.fn, whoIs: async () => ({ id: "login-1", role: "reader" }), db, sleep: clock.sleep, background: (p: Promise<unknown>) => { pending.push(p); } };
  const ask = async (question: string) => {
    const res: Response = await chat.handle(req("snl-chat", { action: "ask", question }), deps);
    const jobId = (await res.json()).jobId as string;
    while (pending.length) await pending.shift();
    return db.jobs.get(jobId)! as any;
  };
  return { claude, ask };
}

// ---------- Ask Claude: a reply cut short because it didn't fit the strict tools ----------
{
  const w = world([
    { content: [thinking(), LOOK("t1")] },
    { content: [thinking(), say("Half an ans"), LOOK("bad")], stop_reason: FAILED },
    { content: [thinking(), say("The whole answer.")] }, NO_TABLE]);
  const job = await quiet(() => w.ask("What is Calloway Insurance Co's surplus?"));
  const [a, b, c] = w.claude.calls.map((x) => x.body);
  ok("the step is asked for again and the answer finishes", job.status === "done" && w.claude.calls.length === 4, { status: job.status, error: job.error, calls: w.claude.calls.length });
  ok("only the whole reply is shown", same(job.result.answer.map((s: any) => s.text), ["The whole answer."]), job.result?.answer);
  ok("the cut-short reply's lookup isn't run, and nothing of it goes back to Claude", !JSON.stringify(c.messages).includes("Half an ans") && !JSON.stringify(c.messages).includes('"bad"'));
  ok("the new try sends the same tools with strict off", same(a.tools, C.TOOLS) && same(b.tools, C.TOOLS) && same(c.tools, C.LOOSE_TOOLS));
  ok("earlier thinking goes back while the tools are unchanged, and is taken out once they change", kinds(b).includes("thinking") && !kinds(c).includes("thinking"), { b: kinds(b), c: kinds(c) });
  ok("the earlier lookup and its result stay", kinds(c).includes("tool_use") && JSON.stringify(c.messages).includes('"tool_use_id":"t1"'));
  ok("the cut-short reply is counted in the usage, as it is billed", job.result.usage.outputTokens === 800, job.result.usage);
}
{
  const w = world([{ content: [say("Half")], stop_reason: FAILED }, { content: [say("Half")], stop_reason: FAILED }]);
  const job = await quiet(() => w.ask("Q"));
  ok("cut short with strict already off: the answer stops with a plain message, never a loop", job.status === "error" && w.claude.calls.length === 2 && job.error === "Claude's reply came back unreadable. Ask again.", { calls: w.claude.calls.length, error: job.error });
}

// ---------- strict tools refused part way through an answer ----------
{
  const w = world([{ content: [thinking(), { type: "redacted_thinking", data: "opaque" }, LOOK("t1")] }, refuse(), { content: [thinking(), LOOK("t2")] }, { content: [say("Done.")] }, NO_TABLE]);
  const job = await quiet(() => w.ask("Q"));
  const [, , c, d] = w.claude.calls.map((x) => x.body);
  ok("the answer carries on with strict off and no thinking from under the old tools", job.status === "done" && same(c.tools, C.LOOSE_TOOLS) && same(kinds(c), ["tool_use"]), { error: job.error, c: kinds(c) });
  ok("thinking written after the change goes back as usual", same(kinds(d), ["tool_use", "thinking", "tool_use"]), kinds(d));
}
{
  const st: any = { messages: [{ role: "user", content: "Q" }, { role: "assistant", content: "Earlier answer" }, { role: "assistant", content: [thinking()] }, { role: "user", content: [{ type: "text", text: "Q2" }] }] };
  C.goLoose(st);
  ok("a turn left with nothing in it is dropped; every other message is unchanged", st.looseTools === true && same(st.messages, [{ role: "user", content: "Q" }, { role: "assistant", content: "Earlier answer" }, { role: "user", content: [{ type: "text", text: "Q2" }] }]), st.messages);
}

// ---------- the table, the profile text and the filing summaries ----------
{
  const TABLE = { needs_table: true, title: "Forms", columns: ["Company", "Form number"], rows: [{ cells: ["Calloway Home Co", "CHO 30 01"] }], notes: [] };
  const st = { ...C.newState("Q", [], "2026-12-22"), final: { answer: [{ text: "Calloway Home Co filed form CHO 30 01.", cites: [] }], sources: [] } };
  const c = fakeAnthropic([{ content: [say('{"needs_table": tr')], stop_reason: FAILED }, { content: [say(JSON.stringify(TABLE))] }]);
  const t: any = await quiet(() => C.buildTable(C.makeClient({ env: env({ ANTHROPIC_API_KEY: "k" }), anthropicFetch: c.fetch }), "claude-test-model", "Q", st));
  ok("the table is asked for once more without the shape, and built", c.calls.length === 2 && same(t?.rows, [["Calloway Home Co", "CHO 30 01"]]) && formatOf(c.calls[0].body)?.type === "json_schema" && formatOf(c.calls[1].body) === undefined);
  ok("both replies are counted", st.outputTokens === 400, st.outputTokens);
}
{
  const S = P.sampleFacts("2026-11-14"), T: any = P.plainText(S);
  const wire = { subtitle: T.cover.subtitle, sections: [...P.SECTIONS.map((id: string) => ({ id, title: T[id].title, points: T[id].points })), { id: "questions", title: T.questions.title, points: T.questions.items.map((q: any) => ({ lead: q.title, text: q.text })) }] };
  const ctx = (fetch: typeof globalThis.fetch) => ({ env: env({ ANTHROPIC_API_KEY: "k" }), anthropicFetch: fetch, timeMs: 5000, spRequests: 0 });
  const c = fakeAnthropic([{ content: [say('{"subtitle": "Hal')], stop_reason: FAILED }, { content: [say(JSON.stringify(wire))] }]);
  const out: any = await quiet(() => P.draftText(S, ctx(c.fetch)));
  ok("the profile text is asked for once more without the shape, and Claude's text is used", c.calls.length === 2 && out.text.by === "claude" && formatOf(c.calls[1].body) === undefined, out.text.note);
  ok("both of its replies are counted", out.usage.outputTokens === 400, out.usage);
  const c2 = fakeAnthropic([{ content: [], stop_reason: FAILED }, { content: [], stop_reason: FAILED }]);
  const out2: any = await quiet(() => P.draftText(S, ctx(c2.fetch)));
  ok("failed twice: the plain text, and no third try", c2.calls.length === 2 && out2.text.by === "plain" && out2.text.note === P.NOTES.unusable, { calls: c2.calls.length, note: out2.text.note });
}
{
  const doc = await PDFDocument.create({ updateMetadata: false }); for (let i = 0; i < 30; i++) doc.addPage([612, 792]);
  const front = await D.frontPages(await doc.save({ useObjectStreams: false }), C.LIMITS.sendBytes);
  const meta = D.metaFrom({ trackingNumber: "CALL-FL-1", companyName: "Calloway Home Co", serffFilingStateId: "FL", serffFilingType: "Rate", pages: 30, documentId: 71000001 });
  const c = fakeAnthropic([{ content: [say('{"summ')], stop_reason: FAILED }, { content: [say(JSON.stringify(goodRaw()))] }]);
  const out: any = await quiet(() => D.makeDigest(front, meta, { env: env({ ANTHROPIC_API_KEY: "k" }), anthropicFetch: c.fetch, timeMs: 5000, now: () => Date.parse("2026-12-22T05:00:00Z"), spRequests: 1 }));
  ok("a filing summary is asked for once more without the shape, and made", c.calls.length === 2 && out.problem === null && out.digest !== null && formatOf(c.calls[1].body) === undefined, out.problem);
  ok("both of its replies are counted, and the file is uploaded and deleted once", out.usage.outputTokens === 400 && c.uploads.length === 1 && c.deleted.length === 1, out.usage);
}

// ---------- the starting effort ----------
{
  ok("CLAUDE_EFFORT takes high, medium or low, in any capitals; anything else is high", same([undefined, "", "high", " Medium ", "LOW", "max", "x"].map((v) => C.startingEffort(v)), ["high", "high", "high", "medium", "low", "high", "high"]));
  const w = world([{ content: [LOOK("t1")] }, { content: [say("Done.")] }, NO_TABLE], { CLAUDE_EFFORT: "medium" });
  const job = await quiet(() => w.ask("Q"));
  ok("set to medium, every step of the answer uses it", job.status === "done" && w.claude.calls.slice(0, 2).every((x) => x.body.output_config.effort === "medium"));
  ok("and the answer doesn't claim a step took too long", same(job.result.caps, []), job.result.caps);
}

done();
