// Top carriers (the statutory function's carriers, carriers-cancel and carriers-lines actions, for the Analytics view):
// every bad request refused in plain words; the one statement for a line and a state, a line only, a state only and
// neither, by group and by company; the results worked out by hand (market totals, weighted loss ratios, shares that
// add up to 100, cumulative share, change in share, growth, a company in no group or not listed, a group's members, zero
// and negative premium, a null ratio, rows that disagree, the limit and the count); bindings never written into the SQL;
// the saved answer reused and refreshed, at most once an hour, the oldest removed, a save that fails; the submit-then-check
// route; any login allowed, no login refused; nothing written but the saved answer.
// The statements run for real against made-up views in an in-memory SQLite database behind the fake Snowflake, the way
// the Screener's suite runs them (no functions registered on the SQLite handle, so it runs on Deno 2.5). Every view,
// column, company and figure here is made up.
(globalThis as any).__SNL_TEST__ = true;
import { DatabaseSync } from "node:sqlite";
const statutory = await import(new URL("../../supabase/functions/snl-statutory/index.ts", import.meta.url).href);
import { buildCarriersSql, CARRIERS_COLUMNS, type CarriersRequest, MAP_ONLY_FIELDS, type Mapping, STAT_FIELDS } from "../../supabase/functions/_shared/statutory.ts";
import { CARRIERS_KEEP, CARRIERS_PREFIX, CARRIERS_REFRESH_WAIT, CARRIERS_TIMEOUT, parseCarriers } from "../../supabase/functions/_shared/carriers.ts";
import { SCREEN_FIRST_WAIT_MS } from "../../supabase/functions/_shared/screen.ts";
import { checks, corpdev, env, fakeClock, memoryDb, nobody, reader, req } from "./helpers/fakes.ts";
import { fakeSnowflake, type SfReply } from "./helpers/snowflake.ts";

const { ok, done } = checks();
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const near = (a: unknown, b: number, d = 1e-6) => typeof a === "number" && Math.abs(a - b) < d;
const PAT = { SNOWFLAKE_ACCOUNT: "ab12345", SNOWFLAKE_USER: "svc_snl", SNOWFLAKE_WAREHOUSE: "WH_TEST", SNOWFLAKE_PAT: "test-pat-not-a-secret" };
type Row = Record<string, string | number | null>;

// ---------- made-up views (premiums in thousands, ratios as fractions) ----------
const e = (code: string | null, y: number, st: string, lob: string, v: number | null, name?: string) => ({ NAIC_CD: code, CO_NAME: name ?? (code ? `Co ${code}` : "No code"), STMT_YEAR: y, ST: st, LOB: lob, DPE_000: v });
const l = (code: string | null, y: number, st: string, lob: string, v: number | null) => ({ NAIC_CD: code, STMT_YEAR: y, ST: st, LOB: lob, LR: v });
const NAMES: Record<string, string> = { "91001": "Calloway Insurance Co", "91002": "Calloway Home Co", "91003": "Calloway Coastal Co", "92001": "Tarrow Mutual Insurance Co", "93001": "Nonesuch Casualty Co", "94001": "Nonesuch Specialty Co", "95001": "Nonesuch Mutual Co", "96001": "Nonesuch Indemnity Co", "97001": "Nonesuch Reciprocal Co" };
const E = (code: string | null, y: number, st: string, lob: string, v: number | null) => e(code, y, st, lob, v, code ? NAMES[code] : undefined);
const TABLES: Record<string, Row[]> = {
  IR_EARN_STLINE: [
    // 2025, Florida homeowners
    E("91001", 2025, "FL", "Homeowners", 100000), E("91002", 2025, "FL", "Homeowners", 50000), E("91003", 2025, "FL", "Homeowners", 10000),
    E("92001", 2025, "FL", "Homeowners", 200000), E("93001", 2025, "FL", "Homeowners", 40000),
    E("94001", 2025, "FL", "Homeowners", 0), E("95001", 2025, "FL", "Homeowners", -5000), E("96001", 2025, "FL", "Homeowners", 20000),
    E("97001", 2025, "FL", "Homeowners", 30000), E("97001", 2025, "FL", "Homeowners", 35000),   // two different figures: left out
    E(null, 2025, "FL", "Homeowners", 900000),                                                     // no company code: never counted
    E("91001", 2025, "FL", "Homeowners", 100000),                                                  // an identical repeat: counts once
    // other lines and states, read only when chosen
    E("91001", 2025, "FL", "Commercial auto", 30000), E("91001", 2025, "GA", "Homeowners", 20000),
    // 2024, Florida homeowners
    E("91001", 2024, "FL", "Homeowners", 80000), E("91002", 2024, "FL", "Homeowners", 40000), E("92001", 2024, "FL", "Homeowners", 220000), E("93001", 2024, "FL", "Homeowners", 20000),
    // 2023: outside a two-year range
    E("92001", 2023, "FL", "Homeowners", 999999),
  ],
  IR_LR_STLINE: [
    l("91001", 2025, "FL", "Homeowners", 0.6), l("91002", 2025, "FL", "Homeowners", 0.8), l("91003", 2025, "FL", "Homeowners", 0.5),
    l("92001", 2025, "FL", "Homeowners", 0.7), l("93001", 2025, "FL", "Homeowners", 0.9), l("94001", 2025, "FL", "Homeowners", 0.4),
    l("95001", 2025, "FL", "Homeowners", 1.2), l("96001", 2025, "FL", "Homeowners", null), l("97001", 2025, "FL", "Homeowners", 0.5),
    l("91001", 2025, "FL", "Commercial auto", 0.4), l("91001", 2025, "GA", "Homeowners", 0.5),
    l("91001", 2024, "FL", "Homeowners", 0.65), l("91002", 2024, "FL", "Homeowners", 0.75), l("92001", 2024, "FL", "Homeowners", 0.72), l("93001", 2024, "FL", "Homeowners", 0.85),
  ],
  // the by-state totals: the premium view's states carry a prefix, the ratio view's don't
  IR_EARN_STATE: [
    { NAIC_CD: "91001", CO_NAME: "Calloway Insurance Co", STMT_YEAR: 2025, ST: "Reported:FL", DPE_000: 150000 }, { NAIC_CD: "91001", CO_NAME: "Calloway Insurance Co", STMT_YEAR: 2025, ST: "Reported:GA", DPE_000: 20000 },
    { NAIC_CD: "92001", CO_NAME: "Tarrow Mutual Insurance Co", STMT_YEAR: 2025, ST: "Reported:FL", DPE_000: 210000 }, { NAIC_CD: "92001", CO_NAME: "Tarrow Mutual Insurance Co", STMT_YEAR: 2025, ST: "Reported:TX", DPE_000: 100000 },
    { NAIC_CD: "93001", CO_NAME: "Nonesuch Casualty Co", STMT_YEAR: 2025, ST: "Reported:FL", DPE_000: 40000 },
    { NAIC_CD: "91001", CO_NAME: "Calloway Insurance Co", STMT_YEAR: 2024, ST: "Reported:FL", DPE_000: 120000 }, { NAIC_CD: "92001", CO_NAME: "Tarrow Mutual Insurance Co", STMT_YEAR: 2024, ST: "Reported:FL", DPE_000: 230000 },
    { NAIC_CD: "93001", CO_NAME: "Nonesuch Casualty Co", STMT_YEAR: 2024, ST: "Reported:FL", DPE_000: 20000 },
  ],
  IR_LR_STATE: [
    { NAIC_CD: "91001", STMT_YEAR: 2025, ST: "FL", LR: 0.6 }, { NAIC_CD: "91001", STMT_YEAR: 2025, ST: "GA", LR: 0.5 }, { NAIC_CD: "92001", STMT_YEAR: 2025, ST: "FL", LR: 0.7 },
    { NAIC_CD: "92001", STMT_YEAR: 2025, ST: "TX", LR: 0.8 }, { NAIC_CD: "93001", STMT_YEAR: 2025, ST: "FL", LR: 0.9 },
    { NAIC_CD: "91001", STMT_YEAR: 2024, ST: "FL", LR: 0.65 }, { NAIC_CD: "92001", STMT_YEAR: 2024, ST: "FL", LR: 0.72 }, { NAIC_CD: "93001", STMT_YEAR: 2024, ST: "FL", LR: 0.85 },
  ],
  IR_PREM_LINE: [
    { NAIC_CD: "91001", STMT_YEAR: 2025, LOB: "Homeowners", DPW_000: 1 }, { NAIC_CD: "91001", STMT_YEAR: 2025, LOB: "Commercial auto", DPW_000: 1 }, { NAIC_CD: "92001", STMT_YEAR: 2025, LOB: "Workers comp", DPW_000: 1 },
  ],
  // the company look-up: 93001 and 96001 aren't listed; 92001, 94001 and 95001 are listed in no group
  IR_COMPANIES: [
    { INST_ID: 5001, NAIC_CD: "91001", CO_NAME: "Calloway Insurance Co", GRP_CD: "9100", GRP_NAME: "Calloway Group" },
    { INST_ID: 5002, NAIC_CD: "91002", CO_NAME: "Calloway Home Co", GRP_CD: "9100", GRP_NAME: "Calloway Group" },
    { INST_ID: 5003, NAIC_CD: "91003", CO_NAME: "Calloway Coastal Co", GRP_CD: "9100", GRP_NAME: "Calloway Group" },
    { INST_ID: 5004, NAIC_CD: "92001", CO_NAME: "Tarrow Mutual Insurance Co", GRP_CD: null, GRP_NAME: null },
    { INST_ID: 5005, NAIC_CD: "94001", CO_NAME: "Nonesuch Specialty Co", GRP_CD: null, GRP_NAME: null },
    { INST_ID: 5006, NAIC_CD: "95001", CO_NAME: "Nonesuch Mutual Co", GRP_CD: null, GRP_NAME: null },
  ],
};
const MAPPING: Mapping = { fields: {
  dpw_by_line: { view: "IR_PREM_LINE", entity: { company: "NAIC_CD" }, year: "STMT_YEAR", value: "DPW_000", line: "LOB", scale: 1000 },
  dpe_by_state_line: { view: "IR_EARN_STLINE", entity: { company: "NAIC_CD", name: "CO_NAME" }, year: "STMT_YEAR", value: "DPE_000", state: "ST", line: "LOB", scale: 1000 },
  loss_ratio_by_state_line: { view: "IR_LR_STLINE", entity: { company: "NAIC_CD" }, year: "STMT_YEAR", value: "LR", state: "ST", line: "LOB", scale: 100 },
  dpe_by_state: { view: "IR_EARN_STATE", entity: { company: "NAIC_CD", name: "CO_NAME" }, year: "STMT_YEAR", value: "DPE_000", state: "ST", stateStrip: "Reported:", where: [{ column: "ST", startsWith: "Reported:" }], scale: 1000 },
  loss_ratio_by_state: { view: "IR_LR_STATE", entity: { company: "NAIC_CD" }, year: "STMT_YEAR", value: "LR", state: "ST", scale: 100 },
}, companies: { view: "IR_COMPANIES", institution: "INST_ID", company: "NAIC_CD", name: "CO_NAME", groupCode: "GRP_CD", groupName: "GRP_NAME" } };

// ---------- the SQL run for real: SQLite stands in for Snowflake's engine (as in the Screener's suite) ----------
function sqlite(tables: Record<string, Row[]>) {
  const d = new DatabaseSync(":memory:");
  d.exec("ATTACH ':memory:' AS XPRESSFEED");
  for (const [name, rows] of Object.entries(tables)) {
    const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    d.exec(`CREATE TABLE XPRESSFEED.${name} (${cols.map((c) => `${c} ${rows.some((r) => typeof r[c] === "number") ? "REAL" : "TEXT"}`).join(", ")})`);
    const ins = d.prepare(`INSERT INTO XPRESSFEED.${name} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`);
    for (const r of rows) ins.run(...cols.map((c) => r[c] ?? null));
  }
  // Snowflake's STARTSWITH in SQLite's own words, rewritten in the text (no functions registered on the handle)
  const inSqlite = (statement: string) => statement.replace(/\bSTARTSWITH\(([^(),]+), ([^(),]+)\)/g, "(instr($1, $2) = 1)");
  return (statement: string, bindings: { type: string; value: string }[]): SfReply => {
    const holes = (statement.match(/\?/g) ?? []).length;
    if (holes !== bindings.length) return { error: { status: 422, message: `Bind variable ? not set (${holes} in the statement, ${bindings.length} bound).` } };
    if (statement.includes(";")) return { error: { status: 422, message: "Actual statement count 2 did not match the desired statement count 1." } };
    try {
      const st = d.prepare(inSqlite(statement.replace(/MI_XPRESSCLOUD\./g, "")));
      const rows = st.all(...bindings.map((b) => (b.type === "TEXT" ? b.value : Number(b.value)))) as Row[];
      const columns = (st as any).columns ? (st as any).columns().map((c: any) => c.name) : Object.keys(rows[0] ?? {});
      return { columns, rows: rows.map((r) => columns.map((c: string) => r[c] ?? null)) };
    } catch (err) { return { error: { status: 422, message: `SQL compilation error: ${(err as Error).message}` } }; }
  };
}

function world(o: { mapping?: Mapping | null; secrets?: Record<string, string>; tables?: Record<string, Row[]> } = {}) {
  const clock = fakeClock("2026-11-13T12:00:00Z"), db = memoryDb(clock), run = sqlite(o.tables ?? TABLES);
  const sf = fakeSnowflake(clock, { on: (s, b) => run(s, b) });
  if (o.mapping !== null) db.settings.set("statutory_mapping", structuredClone(o.mapping ?? MAPPING) as unknown as Record<string, unknown>);
  const logs: string[] = [];
  const deps = { env: env(o.secrets ?? PAT), fetch: sf.fetch, now: clock.fn, whoIs: reader, db, sleep: clock.sleep };
  const call = async (body: unknown, over: Record<string, unknown> = {}) => {
    const keep = console.log, keepErr = console.error;
    console.log = (...a: unknown[]) => logs.push(a.map(String).join(" ")); console.error = (...a: unknown[]) => logs.push(a.map(String).join(" "));
    try { const res: Response = await statutory.handle(req("snl-statutory", body), { ...deps, ...over }); return { status: res.status, body: await res.json() }; }
    finally { console.log = keep; console.error = keepErr; }
  };
  return { clock, db, sf, call, logs };
}
const ask = (o: Record<string, unknown> = {}) => ({ action: "carriers", year: 2025, years: 2, line: "Homeowners", state: "FL", ...o });
const names = (b: any) => (b.carriers ?? []).map((c: any) => c.name);
const one = (b: any, code: string) => (b.carriers ?? []).find((c: any) => c.code === code);
const M = 1e6;

// ---------- the two figures: added like the state map's, asked for by nobody else ----------
{
  const ids = STAT_FIELDS.map((f) => f.id as string);
  ok("two new figures, by state and line, after the state map's", same(ids.slice(-3), ["dpw_by_state_line", "dpe_by_state_line", "loss_ratio_by_state_line"])
    && same(STAT_FIELDS.slice(-2).map((f) => [f.label, f.unit, f.by]), [["Direct premiums earned by state and line", "usd", "state_line"], ["Direct loss ratio by state and line", "pct", "state_line"]]));
  ok("neither is asked for by default, by a profile or by Claude (both are map-only)", same(MAP_ONLY_FIELDS, ["dpw_by_state_line", "dpe_by_state_line", "loss_ratio_by_state_line"]));
  const { PROFILE_FIELDS } = await import("../../supabase/functions/_shared/profile.ts");
  const { CLAUDE_STAT_IDS } = await import("../../supabase/functions/_shared/chat.ts");
  const { DEFAULT_STAT_FIELDS } = await import("../../supabase/functions/_shared/statutory.ts");
  for (const id of ["dpe_by_state_line", "loss_ratio_by_state_line"]) {
    ok(`${id}: not in the Statutory view's defaults, the profile's figures or Claude's list`, !(DEFAULT_STAT_FIELDS as string[]).includes(id) && !(PROFILE_FIELDS as string[]).includes(id) && !CLAUDE_STAT_IDS.includes(id));
  }
}

// ---------- request checking: every bad input refused in plain words ----------
{
  const w = world();
  const BAD: [string, Record<string, unknown>, RegExp][] = [
    ["an unknown key", { colour: "red" }, /doesn't take "colour"/],
    ["a year before 1990", { year: 1980 }, /whole year from 1990 to 2026/],
    ["a year in the future", { year: 2027 }, /whole year from 1990 to 2026/],
    ["a year as text", { year: "2025" }, /whole year/],
    ["one year back", { years: 1 }, /from 2 to 10/],
    ["eleven years", { years: 11 }, /from 2 to 10/],
    ["years reaching back before 1990", { year: 1992, years: 5 }, /before 1990/],
    ["a line that is a list", { line: ["Homeowners"] }, /one line name/],
    ["a line with a line break", { line: "Home\nowners" }, /one line name/],
    ["a line too long", { line: "x".repeat(121) }, /up to 120 characters/],
    ["a state that isn't two letters", { state: "Florida" }, /two-letter code/],
    ["two states", { state: ["FL", "GA"] }, /two-letter code/],
    ["an unknown basis", { by: "state" }, /by must be "group"/],
    ["a limit of 251", { limit: 251 }, /from 1 to 250/],
    ["a limit of 0", { limit: 0 }, /from 1 to 250/],
    ["refresh as text", { refresh: "yes" }, /refresh must be true or false/],
  ];
  for (const [name, o, re] of BAD) {
    const r = await w.call(ask(o));
    ok(`refused: ${name}`, r.status === 400 && r.body.error === "bad" && re.test(r.body.message) && !/\u2014/.test(r.body.message), r.body);
  }
  ok("nothing bad reached Snowflake", w.sf.statements.length === 0);
  const p = parseCarriers({ action: "carriers" }, 2026);
  ok("an empty request is the last full year, five years, all lines and states, by group, the largest 50", p.ok && same(p.r, { year: 2025, years: 5, line: null, state: null, by: "group", limit: 50 }) && p.refresh === false, p);
  const q = parseCarriers({ line: "  Homeowners ", state: " fl ", line2: undefined } as any, 2026);
  ok("an unknown key is refused even when empty", !q.ok);
  const q2 = parseCarriers({ line: "  Homeowners ", state: " fl ", by: "company" }, 2026);
  ok("the line is trimmed and the state upper-cased", q2.ok && q2.r.line === "Homeowners" && q2.r.state === "FL" && q2.r.by === "company", q2);
  const q3 = parseCarriers({ line: "", state: null }, 2026);
  ok("an empty line or a null state means all of them", q3.ok && q3.r.line === null && q3.r.state === null);
}

// ---------- who can use it ----------
{
  const w = world();
  const r = await w.call(ask(), { whoIs: reader });
  ok("an ordinary login may ask", r.status === 200 && Array.isArray(r.body.carriers), r.body);
  const c = await world().call(ask(), { whoIs: corpdev });
  ok("so may Corp Dev", c.status === 200);
  const n = await w.call(ask(), { whoIs: nobody });
  ok("no login is refused", n.status === 401 && n.body.error === "signin");
  const lines = await w.call({ action: "carriers-lines", year: 2025 }, { whoIs: reader });
  ok("any login gets S&P's line names, the Screener's list", lines.status === 200 && same(lines.body.lines, ["Commercial auto", "Homeowners", "Workers comp"]), lines.body);
  const sc = await w.call({ action: "screen-lines", year: 2025 }, { whoIs: reader });
  ok("the Screener's own line names stay Corp Dev only", sc.status === 403 && sc.body.message === "Only Corp Dev logins can run the Screener.");
  ok("a bad year for the line names is refused", (await w.call({ action: "carriers-lines", year: 1900 })).status === 400);
  const off = await world({ secrets: {} }).call(ask());
  ok("before Snowflake is set up (and nothing saved) it says so: 503 not_configured", off.status === 503 && off.body.error === "not_configured", off.body);
  const offLines = await world({ secrets: {} }).call({ action: "carriers-lines" });
  ok("and so do the line names", offLines.status === 503 && offLines.body.error === "not_configured");
}

// ---------- a line and a state, by group: worked out by hand ----------
{
  const w = world();
  const r = await w.call(ask());
  const b = r.body;
  ok("answers 200 with the request as checked", r.status === 200 && same(b.request, { year: 2025, years: 2, line: "Homeowners", state: "FL", by: "group", limit: 50 }) && b.fromYear === 2024, b.request);
  ok("the figures read: by state and line", same(b.figures, { premium: "dpe_by_state_line", ratio: "loss_ratio_by_state_line" }));
  const m25 = b.market.find((m: any) => m.year === 2025), m24 = b.market.find((m: any) => m.year === 2024);
  ok("one market row a year, oldest first", same(b.market.map((m: any) => m.year), [2024, 2025]));
  ok("market premiums earned 2025: 100 + 50 + 10 + 200 + 40 + 0 - 5 + 20 = $415M (zero and negative kept as reported; the odd company and the row with no code left out; the identical repeat once)", m25.premium === 415 * M, m25);
  ok("market loss ratio 2025: (60 + 40 + 5 + 140 + 36) / (100 + 50 + 10 + 200 + 40) = 281 / 400 = 70.25%, counting only companies with both", near(m25.lossRatio, 70.25), m25.lossRatio);
  ok("market 2024: $360M at (52 + 30 + 158.4 + 17) / 360 = 71.5%", m24.premium === 360 * M && near(m24.lossRatio, 71.5), m24);
  ok("market growth: (415 - 360) / 360 = 15.28%", near(m25.growth, 15.2777778, 1e-5) && m24.growth === null, [m25.growth, m24.growth]);
  ok("the number of companies counted each year (the odd one not among them)", m25.companies === 8 && m24.companies === 4, [m25.companies, m24.companies]);
  ok("carriers ranked by premiums earned: Tarrow, the Calloway group, then the companies on their own", same(names(b), ["Tarrow Mutual Insurance Co", "Calloway Group", "Nonesuch Casualty Co", "Nonesuch Indemnity Co", "Nonesuch Specialty Co", "Nonesuch Mutual Co"]), names(b));
  ok("ranks 1 to 6, the number of carriers, not cut", same(b.carriers.map((c: any) => c.rank), [1, 2, 3, 4, 5, 6]) && b.total === 6 && b.cut === false && b.limit === 50, [b.total, b.cut]);
  const g = one(b, "9100"), t = one(b, "92001");
  ok("the group: kind, NAIC group code, $160M", g.kind === "group" && g.premium === 160 * M && g.companies === 3, g);
  ok("the group's loss ratio is weighted by premiums earned within it: (60 + 40 + 5) / 160 = 65.625%", near(g.lossRatio, 65.625), g.lossRatio);
  ok("a company in no group stands on its own, by company code", t.kind === "company" && t.code === "92001" && t.premium === 200 * M && near(t.lossRatio, 70), t);
  ok("shares are of the market total: 200 / 415 and 160 / 415", near(t.share, 48.1927711, 1e-5) && near(g.share, 38.5542169, 1e-5), [t.share, g.share]);
  ok("shares across every carrier add up to 100", near(b.carriers.reduce((a: number, c: any) => a + c.share, 0), 100, 1e-6), b.carriers.map((c: any) => c.share));
  ok("cumulative share runs down the ranks and ends at 100", near(b.carriers[1].cumShare, 86.746988, 1e-5) && near(b.carriers[b.carriers.length - 1].cumShare, 100, 1e-6), b.carriers.map((c: any) => c.cumShare));
  ok("change in share on the year before, in points: Tarrow 48.19 - 61.11, the group 38.55 - 33.33", near(t.shareChange, 48.1927711 - 61.1111111, 1e-5) && near(g.shareChange, 38.5542169 - 33.3333333, 1e-5), [t.shareChange, g.shareChange]);
  ok("growth in premiums earned on the year before: Tarrow -9.09%, the group +33.3%, a carrier new this year n/d", near(t.growth, -9.0909091, 1e-5) && near(g.growth, 33.3333333, 1e-5) && one(b, "96001").growth === null && one(b, "96001").shareChange === null);
  ok("each carrier's earlier years ride along, for the chart", same(g.history.map((h: any) => [h.year, h.premium]), [[2024, 120 * M], [2025, 160 * M]]) && near(g.history[0].lossRatio, (52 + 30) / 120 * 100, 1e-6) && near(g.history[0].share, 33.3333333, 1e-5), g.history);
  ok("the group's members, largest first, with their own figures", same(g.members.map((x: any) => [x.code, x.name, x.premium]), [["91001", "Calloway Insurance Co", 100 * M], ["91002", "Calloway Home Co", 50 * M], ["91003", "Calloway Coastal Co", 10 * M]]) && near(g.members[1].lossRatio, 80) && near(g.members[0].share, 100 / 415 * 100, 1e-6) && g.membersMore === 0, g.members);
  const zero = one(b, "94001"), neg = one(b, "95001"), nul = one(b, "96001");
  ok("zero premium: kept, loss ratio n/d, share 0", zero.premium === 0 && zero.lossRatio === null && zero.share === 0, zero);
  ok("negative premium: kept as reported, loss ratio n/d, its share below zero", neg.premium === -5 * M && neg.lossRatio === null && neg.share < 0, neg);
  ok("a null loss ratio: premiums counted, loss ratio n/d, and left out of the market's", nul.premium === 20 * M && nul.lossRatio === null);
  ok("the top 5 and top 10 shares", near(b.top5Share, (200 + 160 + 40 + 20 + 0) / 415 * 100, 1e-6) && near(b.top10Share, 100, 1e-6), [b.top5Share, b.top10Share]);
  ok("how many companies stand on their own: 5 (3 in no group, 2 not listed by the look-up)", same(b.standalone, { count: 5, notListed: 2, twoGroups: 0 }), b.standalone);
  const notes = b.notes as string[];
  ok("a note says which figures were read", notes[0] === "Read from direct premiums earned by state and line and direct loss ratio by state and line (dpe_by_state_line, loss_ratio_by_state_line), for Homeowners in FL.", notes[0]);
  ok("notes for zero or negative premium, a missing ratio, the odd company and those on their own, in plain words",
    notes.includes("2 companies had zero or negative direct premiums earned in 2025: they are in the market total as reported, and their loss ratio is n/d.")
    && notes.includes("The loss ratio is n/d for 1 company in 2025: S&P's rows give no direct loss ratio for its premiums. It is left out of the weighted loss ratios.")
    && notes.includes("1 company was left out of 2025: S&P's rows give it two premium figures for the same state and line.")
    && notes.includes("5 companies in 2025 stand on their own under their own name: in no NAIC group in the company look-up (3), not listed by it (2), or listed in two groups (0).")
    && notes.every((n) => !/\u2014/.test(n)), notes);
  ok("fetched now, not from the store, saved", b.fetchedAt === "2026-11-13T12:00:00.000Z" && b.fromStore === false && b.saved === true && b.refreshAfter === "2026-11-13T13:00:00.000Z");
  const s = w.sf.statements[0];
  ok("one statement, on Snowflake's asynchronous route, with the five-minute timeout", w.sf.statements.length === 1 && /^WITH /.test(s.statement) && !s.statement.includes(";") && s.body.timeout === 300 && w.sf.log.some((c) => c.path === "/api/v2/statements" && c.query.async === "true"));
  ok("the line, the state and the years are bindings, never text in the statement", !/Homeowners|'FL'|2025|2024/.test(s.statement) && s.bindings.some((x: any) => x.value === "Homeowners" && x.type === "TEXT") && s.bindings.some((x: any) => x.value === "FL") && s.bindings.filter((x: any) => x.value === "2025").length >= 2, s.statement);
  const pRead = s.statement.slice(s.statement.indexOf("P_ROWS AS ("), s.statement.indexOf("R_ROWS AS ("));
  ok("the premium read has the state, the line and exactly the years needed in its own WHERE, with null codes left out", /WHERE NAIC_CD IS NOT NULL AND STMT_YEAR IN \(\?, \?\) AND ST IN \(\?\) AND LOB IN \(\?\)/.test(pRead) && !/BETWEEN/.test(pRead), pRead);
  ok("distinct (code, year, line, state, value) before any sum", /P_K AS \(SELECT CODE, YR, LINE, ST, MAX\(NAME\) AS NAME, MAX\(VAL\) AS VAL, COUNT\(DISTINCT VAL\) AS N FROM P_S GROUP BY CODE, YR, LINE, ST\)/.test(s.statement) && s.statement.indexOf("P_K AS") < s.statement.indexOf("SUM(P.VAL)"));
  ok("the log says only that it ran, how long and how many rows", w.logs.length === 1 && /^snl-statutory: top carriers ran \(\d+ ms, \d+ rows\)$/.test(w.logs[0]), w.logs);
}

// ---------- by company; the limit and the count ----------
{
  const w = world();
  const r = await w.call(ask({ by: "company" }));
  ok("by company: every company on its own, largest first", same(r.body.carriers.map((c: any) => c.code), ["92001", "91001", "91002", "93001", "96001", "91003", "94001", "95001"]) && r.body.carriers.every((c: any) => c.kind === "company" && !c.members), r.body.carriers.map((c: any) => c.code));
  ok("by company needs no look-up and says nothing about groups", r.body.groupMapped === false && r.body.standalone === null && !w.sf.statements[0].statement.includes("IR_COMPANIES"));
  ok("a company's own loss ratio", near(one(r.body, "91002").lossRatio, 80));
  const lim = await w.call(ask({ by: "company", limit: 3 }));
  ok("the limit: the largest 3 of 8, cut, and the total counts them all", same(lim.body.carriers.map((c: any) => c.code), ["92001", "91001", "91002"]) && lim.body.total === 8 && lim.body.cut === true && lim.body.limit === 3, lim.body);
  ok("the top 5 and top 10 shares are known however few are shown", near(lim.body.top5Share, 410 / 415 * 100, 1e-6) && near(lim.body.top10Share, 100, 1e-6), [lim.body.top5Share, lim.body.top10Share]);
  const st = w.sf.statements[w.sf.statements.length - 1];
  ok("the statement ranks at least 10, so those shares can be worked out, and the limit is a binding", /ORDER BY DPE DESC, KIND, KCODE LIMIT \?\)/.test(st.statement) && st.bindings.some((x: any) => x.value === "10" && x.type === "FIXED"));
}

// ---------- line only, state only, neither ----------
{
  const w = world();
  const lo = await w.call(ask({ state: null, by: "company" }));
  ok("a line in every state: Florida and Georgia homeowners added up ($100M + $20M for Calloway Insurance Co)", one(lo.body, "91001").premium === 120 * M && lo.body.market[1].premium === 435 * M, one(lo.body, "91001"));
  ok("its loss ratio weighted across the states: (60 + 10) / 120", near(one(lo.body, "91001").lossRatio, 70 / 120 * 100, 1e-6));
  ok("another line never comes in", lo.body.carriers.every((c: any) => c.premium !== 150 * M));
  ok("the note says every state was added up", lo.body.notes[0].endsWith("for Homeowners in every state, added up."), lo.body.notes[0]);
  const so = await w.call(ask({ line: null, by: "company" }));
  ok("a state with no line: the by-state totals, so no line is counted twice", same(so.body.figures, { premium: "dpe_by_state", ratio: "loss_ratio_by_state" }) && same(so.body.carriers.map((c: any) => [c.code, c.premium]), [["92001", 210 * M], ["91001", 150 * M], ["93001", 40 * M]]), so.body.carriers);
  ok("the state's prefix on the premium view is taken off, so its rows meet the ratio view's: (147 + 90 + 36) / 400 = 68.25%", near(so.body.market[1].lossRatio, 68.25) && near(one(so.body, "91001").lossRatio, 60), so.body.market);
  ok("the state is bound with the premium view's prefix, and plain for the ratio view", w.sf.statements[1].bindings.some((x: any) => x.value === "Reported:FL") && w.sf.statements[1].bindings.some((x: any) => x.value === "FL"));
  ok("the note names the by-state figures", so.body.notes[0] === "With no line chosen, read from the totals by state, direct premiums earned by state and direct loss ratio by state (dpe_by_state, loss_ratio_by_state), so no line is counted twice; in FL.", so.body.notes[0]);
  const ne = await w.call(ask({ line: null, state: null }));
  ok("neither: every state added up, by group", same(ne.body.carriers.map((c: any) => [c.code, c.premium]), [["92001", 310 * M], ["9100", 170 * M], ["93001", 40 * M]]) && ne.body.market[1].premium === 520 * M, ne.body.carriers);
  ok("weighted over every state: Tarrow (147 + 80) / 310, the market 363 / 520", near(one(ne.body, "92001").lossRatio, 227 / 310 * 100, 1e-6) && near(ne.body.market[1].lossRatio, 363 / 520 * 100, 1e-6));
  const sNe = w.sf.statements[2].statement, pr = sNe.slice(sNe.indexOf("P_ROWS AS ("), sNe.indexOf("R_ROWS AS ("));
  ok("with neither, the read has no state or line condition, only the years", !/ ST IN /.test(pr) && !/LOB IN/.test(pr) && /STMT_YEAR IN \(\?, \?\)/.test(pr), pr);
  const five = await w.call(ask({ years: 5 }));
  ok("five years: one market row for each, empty years n/d, not zero", same(five.body.market.map((m: any) => m.year), [2021, 2022, 2023, 2024, 2025]) && five.body.market[0].premium === null && five.body.market[0].lossRatio === null && five.body.market[0].companies === 0, five.body.market);
  ok("a carrier's years before it wrote anything are n/d", one(five.body, "9100").history[0].premium === null && one(five.body, "92001").history[2].premium === 999999 * 1000);
  ok("five years' reads ask for exactly those five years", (w.sf.statements[3].statement.match(/STMT_YEAR IN \(\?, \?, \?, \?, \?\)/g) ?? []).length === 2);
}

// ---------- groups: refused without the look-up, members capped, a hostile line name ----------
{
  const noLookup = world({ mapping: { fields: MAPPING.fields } });
  const r = await noLookup.call(ask());
  ok("by group without the look-up: refused in plain words, nothing run", r.status === 409 && r.body.error === "group" && /can't be added up by NAIC group/.test(r.body.message) && noLookup.sf.statements.length === 0, r.body);
  const byCo = await noLookup.call(ask({ by: "company" }));
  ok("by company still works without it", byCo.status === 200 && byCo.body.carriers.length === 8);
  const st = await noLookup.call({ action: "status" });
  ok("status says the group choice can't be offered, and which figures can be read", st.body.carriers.group === false && same(st.body.carriers.figures, { dpe_by_state_line: null, loss_ratio_by_state_line: null, dpe_by_state: null, loss_ratio_by_state: null }) && st.body.carriers.lines === null, st.body.carriers);
  // a group of 53 companies: 50 shown, 3 counted
  const big = structuredClone(TABLES);
  for (let i = 0; i < 53; i++) { const c = String(80000 + i); big.IR_EARN_STLINE.push(E(c, 2025, "FL", "Homeowners", 1000 + i)); big.IR_LR_STLINE.push(l(c, 2025, "FL", "Homeowners", 0.5)); big.IR_COMPANIES.push({ INST_ID: 6000 + i, NAIC_CD: c, CO_NAME: `Nonesuch Member ${i} Co`, GRP_CD: "8000", GRP_NAME: "Nonesuch Group" }); }
  const bg = await world({ tables: big }).call(ask());
  const ng = one(bg.body, "8000");
  ok("a group's members are capped at 50, largest first, with a count of the rest", ng.members.length === 50 && ng.membersMore === 3 && ng.companies === 53 && ng.members[0].code === "80052" && ng.premium === (53 * 1000 + 52 * 53 / 2) * 1000, [ng.members.length, ng.membersMore, ng.members[0].code]);
  // two group codes for one company: it stands on its own
  const two = structuredClone(TABLES);
  two.IR_COMPANIES.push({ INST_ID: 5009, NAIC_CD: "93001", CO_NAME: "Nonesuch Casualty Co", GRP_CD: "9300", GRP_NAME: "Nonesuch Group" }, { INST_ID: 5010, NAIC_CD: "93001", CO_NAME: "Nonesuch Casualty Co", GRP_CD: "9400", GRP_NAME: "Other Group" });
  const tw = await world({ tables: two }).call(ask());
  ok("a company the look-up puts in two groups stands on its own, and is counted", one(tw.body, "93001").kind === "company" && same(tw.body.standalone, { count: 5, notListed: 1, twoGroups: 1 }), tw.body.standalone);
  const w = world();
  const h = await w.call(ask({ line: "Home'); DROP TABLE x --" }));
  ok("a hostile line name is only ever a binding, and matches nothing", h.status === 200 && h.body.carriers.length === 0 && h.body.total === 0 && !w.sf.statements[0].statement.includes("DROP"), h.body);
  ok("nothing returned is an empty list with market rows, not an error", h.body.market.every((m: any) => m.premium === null && m.companies === 0) && h.body.cut === false);
}

// ---------- figures that can't be used; rows that disagree ----------
{
  const noSl = world({ mapping: { ...MAPPING, fields: { ...MAPPING.fields, loss_ratio_by_state_line: undefined } } });
  const r = await noSl.call(ask());
  ok("a line needs the loss ratio by state and line mapped, and says so by name", r.status === 409 && r.body.error === "not_mapped" && r.body.figure === "loss_ratio_by_state_line" && r.body.message.startsWith("Direct loss ratio by state and line isn't mapped to S&P's data yet, so Top carriers can't use it. A Corp Dev login can map loss_ratio_by_state_line in Field set-up"), r.body);
  const st = await noSl.call({ action: "status" });
  ok("status names the figure that isn't mapped", /isn't mapped/.test(st.body.carriers.figures.loss_ratio_by_state_line) && st.body.carriers.figures.dpe_by_state === null);
  const noDpe = world({ mapping: { ...MAPPING, fields: { ...MAPPING.fields, dpe_by_state: undefined } } });
  const r2 = await noDpe.call(ask({ line: null }));
  ok("no line needs premiums earned by state", r2.status === 409 && r2.body.figure === "dpe_by_state");
  ok("a line still works then", (await noDpe.call(ask())).status === 200);
  const mixed = world({ mapping: { ...MAPPING, fields: { ...MAPPING.fields, dpe_by_state: { ...MAPPING.fields.dpe_by_state!, line: "ST" } } } });
  const r3 = await mixed.call(ask({ line: null }));
  ok("the two figures must both name a line column or neither", r3.status === 409 && /must both name a line column, or neither/.test(r3.body.message), r3.body);
  const negScale = world({ mapping: { ...MAPPING, fields: { ...MAPPING.fields, dpe_by_state_line: { ...MAPPING.fields.dpe_by_state_line!, scale: -1000 } } } });
  ok("a scale below zero is refused", (await negScale.call(ask())).status === 409);
  // a company with two different loss ratios for one state and line: its loss ratio n/d, counted
  const oddR = structuredClone(TABLES);
  oddR.IR_LR_STLINE.push(l("93001", 2025, "FL", "Homeowners", 0.95));
  const o = await world({ tables: oddR }).call(ask({ by: "company" }));
  ok("two different loss ratios: that company's loss ratio is n/d, its premiums still count", one(o.body, "93001").lossRatio === null && one(o.body, "93001").premium === 40 * M && near(o.body.market[1].lossRatio, 245 / 360 * 100, 1e-6), [one(o.body, "93001"), o.body.market[1]]);
  ok("and a note counts it", o.body.notes.includes("The loss ratio is n/d for 1 company in 2025: S&P's rows give it two loss ratios for the same state and line."), o.body.notes);
  // widespread: 12 companies with two premiums each
  const many = structuredClone(TABLES);
  for (let i = 0; i < 12; i++) { const c = String(96100 + i); many.IR_EARN_STLINE.push(E(c, 2025, "FL", "Homeowners", 1000 + i), E(c, 2025, "FL", "Homeowners", 2000 + i)); }
  const wide = await world({ tables: many }).call(ask());
  ok("when it is widespread (13 of 21, above both limits) the answer is refused as a mapping fault", wide.status === 409 && wide.body.error === "fans_out" && wide.body.figure === "dpe_by_state_line" && /S&P's rows give 13 companies of the 21 with premiums in 2025 more than one figure for the same state and line\. So many points to a fault in its mapping/.test(wide.body.message), wide.body);
  const ten = structuredClone(TABLES);
  for (let i = 0; i < 9; i++) { const c = String(96100 + i); ten.IR_EARN_STLINE.push(E(c, 2025, "FL", "Homeowners", 1000 + i), E(c, 2025, "FL", "Homeowners", 2000 + i)); }
  const atFloor = await world({ tables: ten }).call(ask());
  ok("at the floor of 10 it still answers, leaving those 10 out", atFloor.status === 200 && atFloor.body.notes.includes("10 companies were left out of 2025: S&P's rows give them two premium figures for the same state and line."), atFloor.body.notes);
  const bad = buildCarriersSql("MI-X", "XPRESSFEED", MAPPING, { year: 2025, years: 2, line: null, state: null, by: "group", limit: 50 } as CarriersRequest);
  ok("a bad database name is refused", "problem" in bad && bad.code === "sql");
  const okSql = buildCarriersSql("MI_XPRESSCLOUD", "XPRESSFEED", MAPPING, { year: 2025, years: 2, line: "Homeowners", state: "FL", by: "group", limit: 50 });
  ok("the result columns are fixed, for the handle check", !("problem" in okSql) && same(okSql.resultColumns, CARRIERS_COLUMNS));
}

// ---------- the saved answer: reused, refreshed once an hour, the oldest removed; nothing else written ----------
{
  const w = world();
  const settingsBefore = JSON.stringify([...w.db.settings.entries()]);
  const a = await w.call(ask());
  const ids = [...w.db.store.keys()];
  ok("a finished answer is saved under one id, in the statutory store", ids.length === 1 && ids[0].startsWith(CARRIERS_PREFIX) && w.db.store.get(ids[0])!.kind === "statutory", ids);
  ok("its label says what it is, with no company in it", w.db.store.get(ids[0])!.label === "carriers 2025 2y Homeowners FL group 50");
  w.clock.now += 10 * 60_000;
  const b = await w.call(ask());
  ok("the same request again opens the saved answer: no statement, its own fetched time", w.sf.statements.length === 1 && b.body.fromStore === true && b.body.saved === true && b.body.fetchedAt === a.body.fetchedAt && same(b.body.carriers, a.body.carriers), b.body.fromStore);
  const c = await w.call(ask({ refresh: true }));
  ok("Refresh within the hour: refused in plain words, the saved answer shown, nothing asked of Snowflake", c.status === 200 && w.sf.statements.length === 1 && c.body.fromStore === true && c.body.refreshRefused === CARRIERS_REFRESH_WAIT && c.body.refreshAfter === "2026-11-13T13:00:00.000Z", c.body);
  w.clock.now += 51 * 60_000;
  const d = await w.call(ask({ refresh: true }));
  ok("after an hour Refresh asks Snowflake again and saves the new answer", w.sf.statements.length === 2 && d.body.fromStore === false && d.body.saved === true && d.body.fetchedAt === "2026-11-13T13:01:00.000Z" && !("refreshRefused" in d.body) && w.db.store.size === 1, d.body.fetchedAt);
  const other = await w.call(ask({ by: "company" }));
  ok("another request is its own saved answer", other.body.fromStore === false && w.db.store.size === 2);
  ok("nothing is written but saved answers: the settings are as they were", JSON.stringify([...w.db.settings.entries()]) === settingsBefore && [...w.db.store.keys()].every((k) => k.startsWith(CARRIERS_PREFIX)));
  const changed = structuredClone(MAPPING); changed.fields.dpe_by_state_line!.where = [{ column: "LOB", notEquals: "Total" }];
  w.db.settings.set("statutory_mapping", changed as unknown as Record<string, unknown>);
  const e2 = await w.call(ask());
  ok("a corrected mapping is used at once (it is part of the saved answer's id)", e2.body.fromStore === false && w.sf.statements.length === 4);
  // saved answers open without Snowflake
  const offDeps = { env: env({}) };
  const off = await w.call(ask(), offDeps);
  ok("a saved answer still opens when Snowflake isn't set up", off.status === 200 && off.body.fromStore === true, off.body);
  // only the newest CARRIERS_KEEP are kept
  const p = world();
  for (let i = 1; i <= CARRIERS_KEEP + 2; i++) { p.clock.now += 1000; await p.call(ask({ by: "company", limit: i })); }
  ok(`only the newest ${CARRIERS_KEEP} saved answers are kept`, CARRIERS_KEEP === 40 && p.db.store.size === CARRIERS_KEEP && [...p.db.store.values()].every((r) => r.label !== "carriers 2025 2y Homeowners FL company 1" && r.label !== "carriers 2025 2y Homeowners FL company 2"), p.db.store.size);
  const keepOther = world();
  keepOther.db.store.set("statutory:abc", { id: "statutory:abc", kind: "statutory", label: "a query", doc: {}, fetched_at: "2020-01-01T00:00:00.000Z" });
  for (let i = 1; i <= CARRIERS_KEEP + 1; i++) { keepOther.clock.now += 1000; await keepOther.call(ask({ by: "company", limit: i })); }
  ok("a statutory query's saved result is left alone when old answers are removed", keepOther.db.store.has("statutory:abc") && keepOther.db.store.size === CARRIERS_KEEP + 1);
  // a save that fails: the answer still comes back, not saved, with a note
  const f = world();
  (f.db as any).putStore = async () => false;
  const fr = await f.call(ask());
  ok("when the answer can't be kept it is still shown, saved false, and a note says the next look fetches it again", fr.status === 200 && fr.body.saved === false && fr.body.notes.includes("This answer couldn't be kept, so showing it again will fetch it again from Snowflake.") && fr.body.carriers.length === 6, fr.body.saved);
  const f2 = world();
  (f2.db as any).putStore = async () => { throw new Error("relation does not exist"); };
  (f2.db as any).getStore = async () => { throw new Error("relation does not exist"); };
  const fr2 = await f2.call(ask());
  ok("and when the store can't be read or written at all, the answer still comes back", fr2.status === 200 && fr2.body.saved === false && fr2.body.fromStore === false, fr2.body);
}

// ---------- submit, then read by handle ----------
{
  const w = world();
  w.sf.slowNext = 11;   // finishes just after the first call's 20 seconds
  const t0 = w.clock.now;
  const a1 = await w.call(ask());
  ok("still running after about 20 seconds: says so with the handle, leaves it running, saves nothing", a1.status === 200 && a1.body.running === true && /^[0-9a-f-]{36}$/.test(a1.body.handle) && a1.body.waitedMs <= SCREEN_FIRST_WAIT_MS && w.sf.cancelled.length === 0 && w.db.store.size === 0 && !("carriers" in a1.body), a1.body);
  ok("the first call waited about 20 seconds, no more", w.clock.now - t0 <= SCREEN_FIRST_WAIT_MS);
  const posts = () => w.sf.log.filter((c) => c.method === "POST" && c.path === "/api/v2/statements").length, before = posts();
  const a2 = await w.call({ ...ask(), handle: a1.body.handle });
  ok("asked again with the handle, the finished answer comes back and is saved", a2.status === 200 && a2.body.carriers.length === 6 && a2.body.saved === true && w.db.store.size === 1, a2.body);
  ok("asking again never resubmits", posts() === before);
  const lines = await w.call({ action: "carriers-lines", year: 2025 });
  const other = await w.call({ ...ask(), handle: `01b0c0de-0000-4000-8000-${w.sf.statements.length.toString().padStart(12, "0")}` });
  ok("a handle whose result has other columns is refused, and nothing of it is shown", lines.status === 200 && other.status === 400 && other.body.error === "handle" && other.body.message === "That Top carriers answer can't be read: the result under its reference isn't this request's. Show it again." && !("carriers" in other.body), other.body);
  const bad = await w.call({ ...ask(), handle: "01b0c0de; DROP TABLE x" });
  ok("a handle that isn't the shape Snowflake gives is refused before it is used", bad.status === 400 && bad.body.error === "bad_handle");
  const gone = await w.call({ ...ask(), handle: "01b0c0de-0000-4000-8000-0000000009ff" });
  ok("a handle Snowflake doesn't know: no longer running, in plain words", gone.status === 410 && gone.body.error === "gone" && gone.body.message === "Top carriers is no longer running on Snowflake. Show it again.", gone.body);
  w.sf.slowNext = 100;
  const c1 = await w.call(ask({ by: "company" }));
  const cx = await w.call({ action: "carriers-cancel", handle: c1.body.handle }, { whoIs: reader });
  ok("any login can stop its own run on Snowflake", cx.status === 200 && cx.body.cancelled === true && w.sf.cancelled.includes(c1.body.handle));
  ok("carriers-cancel takes only a handle", (await w.call({ action: "carriers-cancel", handle: c1.body.handle, year: 2025 })).status === 400 && (await w.call({ action: "carriers-cancel" })).status === 400 && (await w.call({ action: "carriers-cancel", handle: "x" })).body.error === "bad_handle");
  w.sf.failNext.push({ status: 408, body: { message: "Statement reached its statement or warehouse timeout of 300 second(s) and was canceled." } });
  const late = await w.call({ ...ask({ by: "company" }), handle: c1.body.handle });
  ok("past Snowflake's five minutes: says so plainly, and gives nothing", late.status === 504 && late.body.error === "timeout" && late.body.message === CARRIERS_TIMEOUT && !("carriers" in late.body), late.body);
  const n = await w.call({ ...ask(), handle: a1.body.handle }, { whoIs: nobody });
  ok("no login: refused before anything", n.status === 401);
}

done();
