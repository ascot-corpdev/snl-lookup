// Top carriers (the Analytics view): for one line of business (or all lines) and one state (or all states), the market's
// direct premiums earned and its direct loss ratio for each year in a range, and the largest carriers in the latest year
// with their share of the market, added up to NAIC groups (or by company). Any signed-in login may ask: these are public
// statutory figures, the same for everyone.
//
// It reads every company, so it runs as ONE Snowflake statement (buildCarriersSql in statutory.ts) through the
// Screener's submit-then-check route (submitOrCheck in screen.ts). A finished answer is kept in public.snl_store (kind
// "statutory", the table and kind statutory results are already saved under, readable by any signed-in login and
// written only by the functions), keyed by the checked request and the mappings it read, and reused until Refresh. The
// same request may be refreshed at most once an hour. At most CARRIERS_KEEP answers are kept; older ones are removed.
//
// Request (plain values):  {year?, years?, line?, state?, by?: "group"|"company", limit?, refresh?, handle?}
// Answer: {request, year, fromYear, figures, market: [{year, premium, lossRatio, growth, companies, carriers}],
//          carriers: [{rank, kind, code, name, premium, lossRatio, share, shareChange, cumShare, growth, history, members?}],
//          total, limit, cut, top5Share, top10Share, standalone, notes, fetchedAt, fromStore, saved, refreshAfter}
// Dollars are US dollars; ratios, shares and growth are in percent; a change in share is in percentage points.

import type { Db } from "./db.ts";
import { shortHash } from "./http.ts";
import { type Snowflake, SNOWFLAKE_NOT_CONFIGURED, SnowflakeError } from "./snowflake.ts";
import { buildCarriersSql, CARRIERS_MEMBERS, carriersFigureProblem, carriersFigures, type CarriersRequest, type CarriersSql, companiesMapped, type Mapping, screenFigureProblem, STAT_FIELDS, type StatFieldId } from "./statutory.ts";
import { SCREEN_HANDLE, SCREEN_ODD_FLOOR, SCREEN_ODD_SHARE, ScreenError, screenLines, submitOrCheck } from "./screen.ts";

export const CARRIERS_DEFAULT_YEARS = 5, CARRIERS_MIN_YEARS = 2, CARRIERS_MAX_YEARS = 10, CARRIERS_DEFAULT_LIMIT = 50, CARRIERS_MAX_LIMIT = 250;
/** How many saved answers are kept: the newest; older ones are removed when a new one is saved. */
export const CARRIERS_KEEP = 40;
/** The same request may be fetched again from Snowflake at most once in this long. */
export const CARRIERS_REFRESH_MS = 60 * 60 * 1000;
export const CARRIERS_PREFIX = "statutory:carriers.";
export const CARRIERS_BAD_HANDLE = "That Top carriers answer can't be read: its reference isn't one Snowflake gives. Show it again.";
export const CARRIERS_WRONG_HANDLE = "That Top carriers answer can't be read: the result under its reference isn't this request's. Show it again.";
export const CARRIERS_GONE = "Top carriers is no longer running on Snowflake. Show it again.";
export const CARRIERS_TIMEOUT = "Top carriers didn't finish in time. Choose a line or a state and show it again.";
export const CARRIERS_REFRESH_WAIT = "This answer was fetched less than an hour ago, so it is shown as saved. The same request can be fetched again once an hour.";
export const CARRIERS_NOT_KEPT = "This answer couldn't be kept, so showing it again will fetch it again from Snowflake.";
const SOURCE = "S&P Global Market Intelligence, SNL Insurance Regulatory Data (Snowflake)";


const labelOf = (id: StatFieldId) => STAT_FIELDS.find((f) => f.id === id)!.label;
const num = (v: unknown) => { const n = v === null || v === undefined || v === "" ? NaN : Number(v); return Number.isFinite(n) ? n : null; };
const txt = (v: unknown) => (v === null || v === undefined ? null : String(v).trim() || null);
const code = (v: unknown) => txt(v)?.replace(/\.0+$/, "") ?? null;
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
const many = (n: number) => `${n} ${n === 1 ? "company" : "companies"}`;

/** Checks a request. Every bad input is refused with a plain message; nothing is silently dropped. */
export function parseCarriers(b: Record<string, unknown>, thisYear: number): { ok: true; r: CarriersRequest; refresh: boolean } | { ok: false; message: string } {
  const bad = (message: string) => ({ ok: false as const, message });
  const extra = Object.keys(b).find((k) => !["action", "year", "years", "line", "state", "by", "limit", "refresh", "handle"].includes(k));
  if (extra) return bad(`Top carriers doesn't take "${extra.slice(0, 40)}". It takes year, years, line, state, by and limit.`);
  const year = b.year === undefined ? thisYear - 1 : b.year;
  if (!Number.isInteger(year) || (year as number) < 1990 || (year as number) > thisYear) return bad(`The year must be a whole year from 1990 to ${thisYear}.`);
  const years = b.years === undefined ? CARRIERS_DEFAULT_YEARS : b.years;
  if (!Number.isInteger(years) || (years as number) < CARRIERS_MIN_YEARS || (years as number) > CARRIERS_MAX_YEARS) return bad(`Years must be a whole number from ${CARRIERS_MIN_YEARS} to ${CARRIERS_MAX_YEARS}.`);
  if ((year as number) - (years as number) + 1 < 1990) return bad("The years would reach back before 1990. Choose a later year or fewer years.");
  let line: string | null = null;
  if (b.line !== undefined && b.line !== null && b.line !== "") {
    if (typeof b.line !== "string" || !b.line.trim() || b.line.trim().length > 120 || /[\u0000-\u001f\u007f]/.test(b.line)) return bad("The line is one line name as S&P gives it, up to 120 characters, or none for all lines.");
    line = b.line.trim();
  }
  let state: string | null = null;
  if (b.state !== undefined && b.state !== null && b.state !== "") {
    const s = typeof b.state === "string" ? b.state.trim().toUpperCase() : "";
    if (!/^[A-Z]{2}$/.test(s)) return bad("The state is one two-letter code, like FL, or none for all states.");
    state = s;
  }
  const by = b.by === undefined ? "group" : b.by;
  if (by !== "group" && by !== "company") return bad('by must be "group" (added up by NAIC group) or "company".');
  const limit = b.limit === undefined ? CARRIERS_DEFAULT_LIMIT : b.limit;
  if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > CARRIERS_MAX_LIMIT) return bad(`limit must be a whole number from 1 to ${CARRIERS_MAX_LIMIT}.`);
  if (b.refresh !== undefined && typeof b.refresh !== "boolean") return bad("refresh must be true or false.");
  return { ok: true, r: { year: year as number, years: years as number, line, state, by, limit: limit as number }, refresh: b.refresh === true };
}

/** What the page needs to know before asking: whether each figure can be read (null, or why not), whether the group
    choice can be offered, and whether S&P's line names can be listed. Part of the status answer. */
export function carriersStatus(mapping: Mapping) {
  const can = (id: StatFieldId) => carriersFigureProblem(id, mapping.fields[id])?.problem ?? null;
  return {
    figures: { dpe_by_state_line: can("dpe_by_state_line"), loss_ratio_by_state_line: can("loss_ratio_by_state_line"), dpe_by_state: can("dpe_by_state"), loss_ratio_by_state: can("loss_ratio_by_state") },
    group: companiesMapped(mapping) && mapping.companies!.groupCode !== undefined,
    lines: screenFigureProblem("dpw_by_line", mapping.fields.dpw_by_line)?.problem ?? null,
  };
}

/** The saved answer's id: the checked request and every part of the mapping it read, so a corrected mapping is used at once. */
export async function carriersStoreId(r: CarriersRequest, mapping: Mapping): Promise<string> {
  const { premium, ratio } = carriersFigures(r.line);
  return CARRIERS_PREFIX + await shortHash(JSON.stringify(["carriers", r.year, r.years, r.line, r.state, r.by, r.limit, mapping.fields[premium] ?? null, mapping.fields[ratio] ?? null, r.by === "group" ? mapping.companies ?? null : null]));
}

type Fig = { dpe: number | null; w: number | null; b: number | null; n: number };
export type CarrierYear = { year: number; premium: number | null; lossRatio: number | null; share: number | null; growth: number | null };
export type Carrier = { rank: number; kind: "group" | "company"; code: string; name: string | null; premium: number | null; lossRatio: number | null; share: number | null;
  shareChange: number | null; cumShare: number | null; growth: number | null; history: CarrierYear[]; companies: number;
  members?: { code: string; name: string | null; premium: number | null; lossRatio: number | null; share: number | null }[]; membersMore?: number };

/** The rows of a finished statement as the answer. A figure whose rows disagree for many companies is refused. */
function readCarriers(rows: Record<string, unknown>[], r: CarriersRequest, built: CarriersSql, fetchedAt: string) {
  const ps = built.pScale, rs = built.rScale;
  const dollars = (v: number | null) => (v === null ? null : r6(v * ps));
  const ratioOf = (f: Fig) => (f.dpe !== null && f.dpe > 0 && f.w !== null && f.b !== null && f.b > 0 ? r6((f.w / f.b) * rs) : null);
  const fig = (x: Record<string, unknown>): Fig => ({ dpe: num(x.DPE), w: num(x.W), b: num(x.B), n: num(x.N) ?? 0 });
  const growthOf = (now: number | null, before: number | null) => (now !== null && before !== null && before > 0 ? r6(((now - before) / before) * 100) : null);
  const years = Array.from({ length: r.years }, (_, i) => built.fromYear + i);

  // the market, one row a year
  const mRows = new Map<number, Record<string, unknown>>();
  for (const x of rows) if (x.T === "M" && num(x.YR) !== null) mRows.set(num(x.YR)!, x);
  const market = years.map((y, i) => {
    const x = mRows.get(y), f = x ? fig(x) : { dpe: null, w: null, b: null, n: 0 };
    const prev = i > 0 ? mRows.get(years[i - 1]) : undefined;
    return { year: y, premium: dollars(f.dpe), lossRatio: ratioOf(f), growth: growthOf(f.dpe, prev ? num(prev.DPE) : null), companies: f.n, carriers: x ? num(x.CARRIERS) ?? 0 : 0,
      odd: { premium: x ? num(x.ODD_P) ?? 0 : 0, ratio: x ? num(x.ODD_R) ?? 0 : 0 }, low: x ? num(x.LOW) ?? 0 : 0, noRatio: x ? num(x.NOLR) ?? 0 : 0,
      standalone: { count: x ? num(x.SOLO) ?? 0 : 0, notListed: x ? num(x.UNLISTED) ?? 0 : 0, twoGroups: x ? num(x.TWOG) ?? 0 : 0 } };
  });
  // rows that disagree: left out, or n/d, and the whole answer refused when it is widespread (the Screener's rule)
  for (const m of market) {
    if (m.odd.premium > Math.max(SCREEN_ODD_FLOOR, SCREEN_ODD_SHARE * (m.companies + m.odd.premium))) {
      throw new ScreenError("fans_out", `${labelOf(built.premium)} can't be used as it is mapped: S&P's rows give ${many(m.odd.premium)} of the ${m.companies + m.odd.premium} with premiums in ${m.year} more than one figure for the same state and line. So many points to a fault in its mapping. Check it in Field set-up: it needs one figure for each company a year, state and line.`, built.premium);
    }
    if (m.odd.ratio > Math.max(SCREEN_ODD_FLOOR, SCREEN_ODD_SHARE * m.companies)) {
      throw new ScreenError("fans_out", `${labelOf(built.ratio)} can't be used as it is mapped: S&P's rows give ${many(m.odd.ratio)} of the ${m.companies} with premiums in ${m.year} more than one loss ratio for the same state and line. So many points to a fault in its mapping. Check it in Field set-up: it needs one figure for each company a year, state and line.`, built.ratio);
    }
  }
  const total = (y: number) => market.find((m) => m.year === y)?.premium ?? null;
  const shareOf = (v: number | null, y: number) => { const t = total(y); return v !== null && t !== null && t > 0 ? r6((v / t) * 100) : null; };

  // the carriers, ranked by premiums earned in the latest year, as the statement ranked them
  const byKey = new Map<string, { kind: "group" | "company"; code: string; name: string | null; years: Map<number, Fig> }>();
  for (const x of rows) {
    if (x.T !== "K" || code(x.KCODE) === null || num(x.YR) === null) continue;
    const k = `${x.KIND}|${code(x.KCODE)}`;
    const c = byKey.get(k) ?? { kind: x.KIND === "G" ? "group" as const : "company" as const, code: code(x.KCODE)!, name: null, years: new Map<number, Fig>() };
    if (num(x.YR) === r.year || !c.name) c.name = txt(x.NAME) ?? c.name;
    c.years.set(num(x.YR)!, fig(x));
    byKey.set(k, c);
  }
  const ranked = [...byKey.values()].filter((c) => c.years.has(r.year)).sort((a, z) => (z.years.get(r.year)!.dpe ?? -Infinity) - (a.years.get(r.year)!.dpe ?? -Infinity)
    || (a.kind === z.kind ? 0 : a.kind === "company" ? -1 : 1) || a.code.localeCompare(z.code, "en", { numeric: true }));
  let cum = 0;
  const all: Carrier[] = ranked.map((c, i) => {
    const history: CarrierYear[] = years.map((y, j) => {
      const f = c.years.get(y), p = f ? dollars(f.dpe) : null, before = j > 0 ? c.years.get(years[j - 1]) : undefined;
      return { year: y, premium: p, lossRatio: f ? ratioOf(f) : null, share: shareOf(p, y), growth: growthOf(f?.dpe ?? null, before?.dpe ?? null) };
    });
    const now = history[history.length - 1], before = history[history.length - 2];
    if (now.share !== null) cum += now.share;
    return { rank: i + 1, kind: c.kind, code: c.code, name: c.name, premium: now.premium, lossRatio: now.lossRatio, share: now.share,
      shareChange: now.share !== null && before.share !== null ? r6(now.share - before.share) : null, cumShare: now.share !== null ? r6(cum) : null, growth: now.growth, history,
      companies: c.years.get(r.year)!.n };
  });
  // a group's member companies in the latest year, largest first, at most CARRIERS_MEMBERS
  for (const c of all) {
    if (c.kind !== "group") continue;
    const mine = rows.filter((x) => x.T === "E" && code(x.KCODE) === c.code).sort((a, z) => (num(a.N) ?? 0) - (num(z.N) ?? 0));
    c.members = mine.slice(0, CARRIERS_MEMBERS).map((x) => { const f = fig({ ...x, N: 0 }), p = dollars(f.dpe); return { code: code(x.CODE) ?? "", name: txt(x.NAME), premium: p, lossRatio: ratioOf(f), share: shareOf(p, r.year) }; });
    c.membersMore = Math.max(0, c.companies - c.members.length);
  }
  const sumShares = (n: number) => { const s = all.slice(0, n).map((c) => c.share); return s.length && s.every((x) => x !== null) ? r6(s.reduce((a, x) => a + x!, 0)) : null; };
  const last = market[market.length - 1];

  const where = r.state ? `in ${r.state}` : "in every state, added up";
  const notes = [
    r.line ? `Read from ${labelOf(built.premium).toLowerCase()} and ${labelOf(built.ratio).toLowerCase()} (${built.premium}, ${built.ratio}), for ${r.line} ${where}.`
      : `With no line chosen, read from the totals by state, ${labelOf(built.premium).toLowerCase()} and ${labelOf(built.ratio).toLowerCase()} (${built.premium}, ${built.ratio}), so no line is counted twice; ${where}.`,
    last.premium !== null && last.premium <= 0 ? `The market's direct premiums earned in ${r.year} are zero or below, so no shares are shown.` : "",
    last.low ? `${many(last.low)} had zero or negative direct premiums earned in ${r.year}: ${last.low === 1 ? "it is" : "they are"} in the market total as reported, and ${last.low === 1 ? "its" : "their"} loss ratio is n/d.` : "",
    last.noRatio ? `The loss ratio is n/d for ${many(last.noRatio)} in ${r.year}: S&P's rows give no direct loss ratio for ${last.noRatio === 1 ? "its" : "their"} premiums. ${last.noRatio === 1 ? "It is" : "They are"} left out of the weighted loss ratios.` : "",
    ...market.filter((m) => m.odd.premium).map((m) => `${many(m.odd.premium)} ${m.odd.premium === 1 ? "was" : "were"} left out of ${m.year}: S&P's rows give ${m.odd.premium === 1 ? "it" : "them"} two premium figures for the same state and line.`),
    ...market.filter((m) => m.odd.ratio).map((m) => `The loss ratio is n/d for ${many(m.odd.ratio)} in ${m.year}: S&P's rows give ${m.odd.ratio === 1 ? "it" : "them"} two loss ratios for the same state and line.`),
    built.group && last.standalone.count ? `${many(last.standalone.count)} in ${r.year} ${last.standalone.count === 1 ? "stands" : "stand"} on ${last.standalone.count === 1 ? "its" : "their"} own under ${last.standalone.count === 1 ? "its" : "their"} own name: in no NAIC group in the company look-up (${last.standalone.count - last.standalone.notListed - last.standalone.twoGroups}), not listed by it (${last.standalone.notListed}), or listed in two groups (${last.standalone.twoGroups}).` : "",
    built.group ? "Groups are as the company look-up has them now, for every year shown." : "",
  ].filter(Boolean);
  return {
    request: r, year: r.year, fromYear: built.fromYear, by: r.by, groupMapped: built.group, figures: { premium: built.premium, ratio: built.ratio },
    market: market.map(({ year, premium, lossRatio, growth, companies, carriers }) => ({ year, premium, lossRatio, growth, companies, carriers })),
    carriers: all.slice(0, r.limit), total: last.carriers, limit: r.limit, cut: last.carriers > Math.min(all.length, r.limit),
    top5Share: sumShares(5), top10Share: sumShares(10),
    standalone: built.group ? last.standalone : null,
    odd: market.map((m) => ({ year: m.year, premium: m.odd.premium, ratio: m.odd.ratio })), low: last.low, noRatio: last.noRatio,
    notes, source: SOURCE, fetchedAt,
  };
}
export type CarriersAnswer = ReturnType<typeof readCarriers>;

/** Runs a checked request: the saved answer when there is one (unless refresh, at most once an hour), otherwise ONE
    statement, submitted on the first call and read by its handle on later calls ({running, handle} until it has
    finished, never a part). A finished answer is saved, and the oldest beyond CARRIERS_KEEP removed. sf is null when
    Snowflake isn't set up: a saved answer still opens. */
export async function runCarriers(sf: Snowflake | null, db: Db, database: string, schema: string, mapping: Mapping, r: CarriersRequest,
  opts: { now: () => number; refresh?: boolean; handle?: string; waitMs?: number; log?: (s: string) => void }) {
  const built = buildCarriersSql(database, schema, mapping, r);
  if ("problem" in built) throw new ScreenError(built.code, built.problem, built.figure);
  const id = await carriersStoreId(r, mapping), started = opts.now();
  const later = (at: string) => new Date(Date.parse(at) + CARRIERS_REFRESH_MS).toISOString();
  if (opts.handle === undefined) {
    let saved = null;
    try { saved = await db.getStore(id); } catch { saved = null; }
    const doc = saved?.doc as (CarriersAnswer & { fetchedAt?: string }) | undefined;
    if (saved && doc && Array.isArray(doc.carriers) && Array.isArray(doc.market)) {
      const at = typeof doc.fetchedAt === "string" ? doc.fetchedAt : saved.fetched_at;
      const fresh = started - Date.parse(at) < CARRIERS_REFRESH_MS;
      if (!opts.refresh || fresh) return { ...doc, fetchedAt: at, fromStore: true, saved: true, refreshAfter: later(at), ...(opts.refresh ? { refreshRefused: CARRIERS_REFRESH_WAIT } : {}) };
    }
  }
  if (!sf) throw new SnowflakeError("not_configured", SNOWFLAKE_NOT_CONFIGURED);
  const got = await submitOrCheck(sf, built, { handle: opts.handle, waitMs: opts.waitMs, wrongHandle: CARRIERS_WRONG_HANDLE });
  if (got.running) return { running: true as const, handle: got.handle, waitedMs: opts.now() - started };
  if (got.result.truncated) throw new ScreenError("sql", "Top carriers came back cut short, so nothing is shown. Show fewer carriers and try again.");
  const fetchedAt = new Date(opts.now()).toISOString();
  const answer = readCarriers(got.result.rows, r, built, fetchedAt);
  (opts.log ?? console.log)(`snl-statutory: top carriers ran (${opts.now() - started} ms, ${got.result.rows.length} rows)`);
  let saved = false;
  try { saved = await db.putStore({ id, kind: "statutory", label: `carriers ${r.year} ${r.years}y ${r.line ?? "all lines"} ${r.state ?? "all states"} ${r.by} ${r.limit}`, doc: answer as unknown as Record<string, unknown> }); }
  catch { saved = false; }
  if (saved && db.pruneStore) { try { await db.pruneStore(CARRIERS_PREFIX, CARRIERS_KEEP); } catch { /* an old answer kept a little longer is no harm */ } }
  return { ...answer, notes: saved ? answer.notes : [...answer.notes, CARRIERS_NOT_KEPT], fromStore: false, saved, refreshAfter: later(fetchedAt) };
}

/** The statutory function's carriers, carriers-cancel and carriers-lines actions, for any signed-in login (the caller
    has checked the login). Gives the status and body to answer with; ScreenError and SnowflakeError are left to the
    caller's own answers, except a statement that ran out of time or is gone. */
export async function serveCarriers(body: Record<string, unknown>, c: { sf: Snowflake | null; db: Db; database: string; schema: string; mapping: Mapping; now: () => number }): Promise<{ status: number; body: Record<string, unknown> }> {
  const thisYear = new Date(c.now()).getUTCFullYear();
  if (body.action === "carriers-lines") {
    // the same list as the Screener's line picker, for any login: S&P's line names are not sensitive
    const year = body.year === undefined ? thisYear - 1 : body.year;
    if (!Number.isInteger(year) || (year as number) < 1990 || (year as number) > thisYear) return { status: 400, body: { error: "bad", message: `The year must be a whole year from 1990 to ${thisYear}.` } };
    if (!c.sf) return { status: 503, body: { error: "not_configured", message: SNOWFLAKE_NOT_CONFIGURED } };
    return { status: 200, body: await screenLines(c.sf, c.database, c.schema, c.mapping, year as number) };
  }
  const handle = body.handle === undefined ? undefined : typeof body.handle === "string" && SCREEN_HANDLE.test(body.handle) ? body.handle : null;
  if (handle === null) return { status: 400, body: { error: "bad_handle", message: CARRIERS_BAD_HANDLE } };
  if (body.action === "carriers-cancel") {
    if (handle === undefined || Object.keys(body).some((k) => k !== "action" && k !== "handle")) return { status: 400, body: { error: "bad", message: "To stop Top carriers, send its handle and nothing else." } };
    if (!c.sf) return { status: 503, body: { error: "not_configured", message: SNOWFLAKE_NOT_CONFIGURED } };
    try { await c.sf.cancel(handle); } catch (e) { if (!(e instanceof SnowflakeError) || e.code === "not_configured") throw e; }   // already gone is fine
    return { status: 200, body: { cancelled: true } };
  }
  const parsed = parseCarriers(body, thisYear);
  if (!parsed.ok) return { status: 400, body: { error: "bad", message: parsed.message } };
  try {
    const out = await runCarriers(c.sf, c.db, c.database, c.schema, c.mapping, parsed.r, { now: c.now, refresh: parsed.refresh, handle });
    return { status: 200, body: out as unknown as Record<string, unknown> };
  } catch (e) {
    // never a part of an answer: one that didn't finish or is gone says so plainly
    if (e instanceof SnowflakeError && e.code === "timeout") return { status: 504, body: { error: "timeout", message: CARRIERS_TIMEOUT } };
    if (e instanceof SnowflakeError && e.code === "gone") return { status: 410, body: { error: "gone", message: CARRIERS_GONE } };
    throw e;
  }
}


