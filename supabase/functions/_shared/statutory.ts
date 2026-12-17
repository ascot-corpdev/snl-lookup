// Statutory financials from SNL Insurance Regulatory Data on Snowflake, driven by a field mapping.
//
// Confirmed by S&P's Snowflake guide: database MI_XPRESSCLOUD, schema XPRESSFEED, tables appear as views, and
// the LOADTRACKER view (PACKAGENAME, TABLENAME, LASTTABLEUPDATETIME) says when each was last loaded.
// NOT confirmed: the name of any Insurance Regulatory view or column. So nothing here names one. The app's
// fields (below) are mapped to real views and columns in the snl_settings row "statutory_mapping", which Corp
// Dev fills in after running Discover. buildSql is the one place a mapping becomes SQL.
// A figure may be read through several joined views in several schemas of the database (FieldMap below); the
// default schema is the SNOWFLAKE_SCHEMA secret. Which schemas, views, joins and run-date views S&P has is
// UNCONFIRMED here: it lives only in the owner's saved mapping.

import type { Db, Entity } from "./db.ts";
import { shortHash } from "./http.ts";
import { type Binding, type Snowflake, SNOWFLAKE_NOT_CONFIGURED, SnowflakeError } from "./snowflake.ts";

export const STAT_FIELDS = [
  { id: "dpw_by_line", label: "Direct premiums written by line", unit: "usd", by: "line" },
  { id: "npw_by_line", label: "Net premiums written by line", unit: "usd", by: "line" },
  { id: "dpw_by_state", label: "Direct premiums written by state", unit: "usd", by: "state" },
  { id: "surplus", label: "Policyholder surplus", unit: "usd", by: "year" },
  { id: "loss_ratio", label: "Loss ratio", unit: "pct", by: "year" },
  // Losses plus loss adjustment expenses (LAE) to premiums. Loss and LAE ratio plus expense ratio is the combined ratio.
  { id: "loss_lae_ratio", label: "Loss and LAE ratio", unit: "pct", by: "year" },
  { id: "expense_ratio", label: "Expense ratio", unit: "pct", by: "year" },
  { id: "combined_ratio", label: "Combined ratio", unit: "pct", by: "year" },
  // Added for company profiles. App-level names only: the owner maps each to S&P's real view and column.
  { id: "gpw", label: "Gross premiums written", unit: "usd", by: "year" },
  { id: "npe", label: "Net premiums earned", unit: "usd", by: "year" },
  { id: "net_income", label: "Net income", unit: "usd", by: "year" },
  { id: "paid_in_capital", label: "Paid-in capital (common stock plus paid-in and contributed surplus)", unit: "usd", by: "year" },
  { id: "total_assets", label: "Total assets", unit: "usd", by: "year" },
  { id: "rbc_ratio", label: "Risk-based capital ratio", unit: "pct", by: "year" },
  { id: "net_reserves", label: "Net loss and LAE reserves", unit: "usd", by: "year" },
  { id: "pyd", label: "Prior-year reserve development (positive is adverse)", unit: "usd", by: "year" },
  { id: "reins_recoverable", label: "Reinsurance recoverables", unit: "usd", by: "year" },
  { id: "ceded_by_reinsurer", label: "Ceded premiums by reinsurer", unit: "usd", by: "item" },
  // Added for the detailed company profile. App-level names only, as above: each is "not mapped" until the owner maps it.
  { id: "assumed_pw", label: "Assumed premiums written", unit: "usd", by: "year" },
  { id: "ceded_pw", label: "Ceded premiums written", unit: "usd", by: "year" },
  { id: "losses_incurred", label: "Net losses and LAE incurred", unit: "usd", by: "year" },
  { id: "uw_gain", label: "Net underwriting gain", unit: "usd", by: "year" },
  { id: "net_inv_income", label: "Net investment income earned", unit: "usd", by: "year" },
  { id: "realized_gains", label: "Net realized capital gains", unit: "usd", by: "year" },
  { id: "dividends_paid", label: "Dividends to stockholders", unit: "usd", by: "year" },
  { id: "capital_contributed", label: "Capital and surplus paid in during the year", unit: "usd", by: "year" },
  { id: "surplus_notes", label: "Surplus notes", unit: "usd", by: "year" },
  { id: "unassigned_funds", label: "Unassigned funds", unit: "usd", by: "year" },
  { id: "cash_from_ops", label: "Net cash from operations", unit: "usd", by: "year" },
  { id: "cash_invested", label: "Cash and invested assets", unit: "usd", by: "year" },
  { id: "bonds", label: "Bonds", unit: "usd", by: "year" },
  { id: "stocks", label: "Common stocks", unit: "usd", by: "year" },
  { id: "cash_short_term", label: "Cash and short-term investments", unit: "usd", by: "year" },
  { id: "premiums_receivable", label: "Premiums receivable", unit: "usd", by: "year" },
  { id: "total_liabilities", label: "Total liabilities", unit: "usd", by: "year" },
  { id: "unearned_premiums", label: "Unearned premiums", unit: "usd", by: "year" },
  { id: "rbc_acl", label: "Authorized control level risk-based capital", unit: "usd", by: "year" },
  { id: "rbc_tac", label: "Total adjusted capital", unit: "usd", by: "year" },
  { id: "pyd_two_year", label: "Two-year reserve development (positive is adverse)", unit: "usd", by: "year" },
  { id: "commission_ratio", label: "Commission ratio", unit: "pct", by: "year" },
  { id: "investment_yield", label: "Net yield on invested assets", unit: "pct", by: "year" },
  { id: "roae", label: "Return on average equity", unit: "pct", by: "year" },
  { id: "npe_by_line", label: "Net premiums earned by line", unit: "usd", by: "line" },
  { id: "loss_lae_ratio_by_line", label: "Loss and LAE ratio by line", unit: "pct", by: "line" },
  { id: "dpe_by_state", label: "Direct premiums earned by state", unit: "usd", by: "state" },
  { id: "loss_ratio_by_state", label: "Direct loss ratio by state", unit: "pct", by: "state" },
  // By counterparty: item is the reinsurer; an optional tag column says, for example, whether it is authorized.
  { id: "recoverable_by_reinsurer", label: "Reinsurance recoverables by reinsurer", unit: "usd", by: "item" },
  // By accident year: item is the accident year, with one set of rows for each statement year.
  { id: "ay_loss_ratio", label: "Net loss and DCC ratio by accident year", unit: "pct", by: "item" },
  { id: "ay_npe", label: "Net premiums earned by accident year", unit: "usd", by: "item" },
  // Added for the Combination view's state map: direct premiums by state and line together, one row for each state and
  // line. App-level name only: "not mapped" until the owner maps it. Asked for only by that map, one year at a time
  // (MAP_ONLY_FIELDS), never by default, by a profile or by Claude.
  { id: "dpw_by_state_line", label: "Direct premiums written by state and line", unit: "usd", by: "state_line" },
] as const;
export type StatFieldId = typeof STAT_FIELDS[number]["id"];
export const MAPPING_ID = "statutory_mapping";
/** The fields a query gets when it names none: the original seven, which the Statutory view shows. The fields
    added for company profiles are there when asked for by name. */
export const DEFAULT_STAT_FIELDS: StatFieldId[] = ["dpw_by_line", "npw_by_line", "dpw_by_state", "surplus", "loss_ratio", "loss_lae_ratio", "expense_ratio", "combined_ratio"];
/** Figures asked for by name by one view only (the Combination view's state map), never by a profile or by Claude:
    by state and line together they can run to many thousands of rows, so the map asks for one year at a time. */
export const MAP_ONLY_FIELDS: StatFieldId[] = ["dpw_by_state_line"];

/** How one app field maps to Snowflake. Column names are whatever Discover shows for the account.
    scale multiplies the stored value: 1000 when the view holds thousands of dollars, 100 when a ratio is held
    as a fraction.
    A figure can sit in one view, or be read through a chain of joined views in several schemas:
    - view is "VIEW" (the default schema, the SNOWFLAKE_SCHEMA secret) or "SCHEMA.VIEW"; as names it ("F").
    - joins (up to 8) each add a view with its own as, joined on columns of views named before it.
    - every column is "COLUMN" or "ALIAS.COLUMN"; with joins it must be "ALIAS.COLUMN", so nothing is ambiguous.
    - where conditions: equals, notEquals, in (up to 80 texts), isNull (true or false), month (1 to 12, the month
      of a date column), startsWith (text at the start). Values are always bound, never written into the SQL, as
      text; Snowflake converts a text value to a number when the column is a number.
    - plus: more columns of the same row added to value. stateStrip: a prefix taken off each state afterwards.
    - sum: true adds up the value over rows that share everything else (many rows per counterparty).
    - latest: a column such as a sequence number; only the row with its highest value is kept for each company,
      year, line, state and item (a restated period keeps only its latest version). Up to 3 columns may be listed,
      the first deciding first.
    - joins[] and where[] entries (and latest columns) may say when: "company", "group" or "snl", to be used only
      for that kind of lookup; a group lookup can then go through a membership view that a company lookup never
      touches. entity.groupName names the group's name column. distinct: true removes the repeated rows such a join
      fans out to (not with sum, which would add up only one of two real rows that happen to be equal).
    - entity.snl and entity.snlName (optional): S&P's own SNL group key (SNL groups and sub-groups alike) and its name
      column. A figure mapped with entity.snl can be looked up by SNL group key (kind "snl"), exactly as entity.group
      allows a lookup by NAIC group code. Either shape works with no code change: the key on the figures' own view
      (S&P's consolidated figures for the group, not a sum of the members), or a membership view joined with
      when: "snl" that maps each company to its SNL group or sub-group (then the members' rows come back, kept apart,
      as for a NAIC group). Which views and columns hold them is UNCONFIRMED here (S&P may still have to add them):
      it lives only in the owner's saved mapping. */
/** The kinds of lookup: by NAIC company code, by NAIC group code, or by S&P's SNL group key (groups and sub-groups). */
export type Kind = "company" | "group" | "snl";
export const KINDS: readonly Kind[] = ["company", "group", "snl"];
/** when: "company", "group" or "snl" uses the entry only for that kind of lookup; without it, the entry is always used. */
export type WhereMap = { column: string; equals?: string; notEquals?: string; in?: string[]; isNull?: boolean; month?: number; startsWith?: string; when?: Kind };
export type JoinMap = { view: string; as: string; on: { left: string; right: string }[]; kind?: "inner" | "left"; when?: Kind };
export type FieldMap = {
  view: string; as?: string; joins?: JoinMap[];
  /** groupName: the name column for group lookups (falls back to name). snl: the SNL group key column; snlName: its
      name column (falls back to name), for lookups by SNL group key. */
  entity: { company?: string; group?: string; name?: string; groupName?: string; snl?: string; snlName?: string };
  year: string; yearIsDate?: boolean;
  value: string;
  line?: string; state?: string;
  /** For a field by counterparty (by "item", such as ceded premiums by reinsurer): the column naming it. */
  item?: string;
  /** For a field by counterparty only: a column of the same row that describes the item (for example whether the
      reinsurer is authorized, or affiliated). Selected as TAG, kept on each row, and grouped on with sum. */
  tag?: string;
  where?: WhereMap[];
  sum?: boolean; latest?: string | (string | { column: string; when?: Kind })[];
  /** SELECT DISTINCT: collapses the repeated rows a join to a list of group members fans out to. Not with sum. */
  distinct?: boolean;
  /** Up to 4 more columns of the same row added to value (a null counts as zero; null only when all are null). */
  plus?: string[];
  /** Text taken off the front of each state before it reaches the page ("Reported:FL" becomes "FL"). */
  stateStrip?: string;
  scale?: number;
};
/** loaded: optional. When S&P's database has no LOADTRACKER, the view each schema has with S&P's run dates, and its
    date column. The app then reports, for each schema a figure came from, the latest date in that view. */
export type LoadedMap = { view: string; at: string };
export type Mapping = { fields: Partial<Record<StatFieldId, FieldMap>>; loaded?: LoadedMap; companies?: CompanyLookupMap };

// A plain name (letters, digits, _ and $), or the same in double quotes for a name that needs its exact case.
const IDENT = /^(?:[A-Za-z_][A-Za-z0-9_$]{0,127}|"[A-Za-z0-9_$ ]{1,127}")$/;
const ident = (s: unknown): s is string => typeof s === "string" && IDENT.test(s);
// An alias for a view in the mapping: short, plain, written into the SQL in double quotes and upper case.
const ALIAS = /^[A-Za-z][A-Za-z0-9_]{0,29}$/;
const MAX_JOINS = 8, MAX_ON = 4, MAX_WHERE = 12, MAX_IN = 80, MAX_TEXT = 200, MAX_PLUS = 4;
const WHERE_OPS = ["equals", "notEquals", "in", "isNull", "month", "startsWith"] as const;
const OPS_WORDS = "equals, notEquals, in, isNull, month or startsWith";

/** "VIEW" or "SCHEMA.VIEW", each part a checked name (a quoted part can't hold a dot, so the split is safe). */
function viewRef(s: unknown): { schema: string | null; view: string } | null {
  if (typeof s !== "string") return null;
  const p = s.split(".");
  if (p.length === 1 && ident(p[0])) return { schema: null, view: p[0] };
  if (p.length === 2 && ident(p[0]) && ident(p[1])) return { schema: p[0], view: p[1] };
  return null;
}
/** "COLUMN" or "ALIAS.COLUMN". The alias comes back in upper case, as Snowflake reads an unquoted name. */
function colRef(s: unknown): { alias: string | null; col: string } | null {
  if (typeof s !== "string") return null;
  if (IDENT.test(s)) return { alias: null, col: s };
  const i = s.indexOf(".");
  if (i < 0) return null;
  const a = s.slice(0, i), c = s.slice(i + 1);
  return ALIAS.test(a) && ident(c) ? { alias: a.toUpperCase(), col: c } : null;
}
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Whether a joins[] or where[] entry (or a latest column) is used for this kind of lookup: always without when. */
const usedFor = (x: unknown, k: Kind) => !isObj(x) || x.when === undefined || x.when === k;
/** The words for one kind of lookup and its code: "NAIC company code", "NAIC group code", "SNL group key". */
export const KIND_CODE: Record<Kind, string> = { company: "NAIC company code", group: "NAIC group code", snl: "SNL group key" };
/** An SNL group or sub-group's key: S&P's statutory entity key, a letter prefix and digits (SNL groups and sub-groups
    share one prefix, so a key doesn't say which level it is). Compared and sent in upper case. */
export const SNL_KEY = /^[A-Za-z]{1,3}[0-9]{1,12}$/;
/** A code of each kind: NAIC codes have up to 6 digits; SNL group keys are S&P statutory entity keys (SNL_KEY). */
export const codeOk = (kind: Kind, code: string) => (kind === "snl" ? SNL_KEY : /^[0-9]{1,6}$/).test(code);
/** An SNL key as it is sent: trimmed and in upper case, or null when it isn't one. */
export const snlKey = (v: unknown): string | null => { const k = v === null || v === undefined || typeof v === "object" ? "" : String(v).trim().toUpperCase(); return SNL_KEY.test(k) ? k : null; };
/** A company or group in plain words when it has no name: "NAIC company 90001", "NAIC group 4410", "SNL group 4012345". */
export const entityWords = (kind: Kind, code: string) => (kind === "snl" ? `SNL group ${code}` : `NAIC ${kind} ${code}`);
/** latest as a list of {column, when?}: a single column, or up to 3 (each "ALIAS.COLUMN" or {column, when}). */
function latestList(f: FieldMap): { column: unknown; when?: unknown }[] {
  const l = f.latest as unknown;
  if (l === undefined) return [];
  return (Array.isArray(l) ? l : [l]).map((x) => (isObj(x) ? { column: x.column, when: x.when } : { column: x }));
}

/** Everything about a field's mapping that doesn't depend on which figure it is. Returns what is wrong, or null.
    A joins[] or where[] entry with when: "company", "group" or "snl" is used only for that kind of lookup, so the
    alias checks run once for each kind the mapping can be looked up by (company when it has entity.company, group
    when it has entity.group, snl when it has entity.snl). */
function shapeProblem(f: FieldMap): string | null {
  if (!viewRef(f.view)) return "view must be a view name";
  if (f.as !== undefined && !(typeof f.as === "string" && ALIAS.test(f.as))) return "as must be a short name: letters, digits and _, starting with a letter";
  const joins = f.joins;
  if (joins !== undefined && (!Array.isArray(joins) || joins.length > MAX_JOINS)) return `joins must be a list of up to ${MAX_JOINS} joins`;
  const joined = !!joins && joins.length > 0;
  if (joined && f.as === undefined) return "as is needed on the main view when there are joins, so each column can say which view it is in";
  const whenOk = (w: unknown) => w === undefined || (KINDS as readonly unknown[]).includes(w);
  const WHEN_WORDS = 'must be "company", "group" or "snl"';
  // Every alias, in the order declared (the main view's, then each join's), whatever kind of lookup it is for.
  const order: string[] = f.as === undefined ? [] : [f.as.toUpperCase()];
  const whenOf = new Map<string, unknown>();
  for (const [i, j] of (joins ?? []).entries()) {
    const at = `joins[${i}]`;
    if (!isObj(j)) return `${at} must be an object with view, as and on`;
    if (!viewRef(j.view)) return `${at}.view must be a view name or SCHEMA.VIEW`;
    if (!(typeof j.as === "string" && ALIAS.test(j.as))) return `${at}.as must be a short name: letters, digits and _, starting with a letter`;
    if (j.kind !== undefined && j.kind !== "inner" && j.kind !== "left") return `${at}.kind must be "inner" or "left"`;
    if (!whenOk(j.when)) return `${at}.when ${WHEN_WORDS}`;
    const me = j.as.toUpperCase();
    if (order.includes(me)) return `alias ${me} is declared more than once`;
    if (!Array.isArray(j.on) || j.on.length < 1 || j.on.length > MAX_ON) return `${at}.on must be a list of 1 to ${MAX_ON} {left, right} pairs`;
    order.push(me);
    whenOf.set(me, j.when);
    for (const [k, o] of (j.on as unknown[]).entries()) {
      if (!isObj(o)) return `${at}.on[${k}] must be {left, right}`;
      for (const side of ["left", "right"] as const) {
        const r = colRef(o[side]);
        if (!r || !r.alias) return `${at}.on[${k}].${side} must be ALIAS.COLUMN`;
        if (!order.includes(r.alias)) return `${at}.on[${k}].${side} names alias ${r.alias}, which isn't declared`;
      }
    }
  }
  if (!isObj(f.entity) || (f.entity.company === undefined && f.entity.group === undefined && f.entity.snl === undefined)) return "entity needs a company, group or snl column";
  const kinds: Kind[] = KINDS.filter((k) => f.entity[k] !== undefined);
  // An alias missing from one kind's chain is joined only for the kind its join's when names.
  const onlyFor = (a: string) => `which is only joined for ${whenOf.get(a)} lookups`;
  // The aliases each kind of lookup has, and each join's links checked within that kind's chain.
  const has = new Map<Kind, string[]>();
  for (const kind of kinds) {
    const mine: string[] = f.as === undefined ? [] : [f.as.toUpperCase()];
    for (const [i, j] of (joins ?? []).entries()) {
      if (!usedFor(j, kind)) continue;
      const me = j.as.toUpperCase(), before = [...mine];
      mine.push(me);
      for (const [k, o] of j.on.entries()) {
        const sides: string[] = [];
        for (const side of ["left", "right"] as const) {
          const a = colRef(o[side])!.alias!;
          if (!mine.includes(a)) return `joins[${i}].on[${k}].${side} names alias ${a}, ${onlyFor(a)}`;
          sides.push(a);
        }
        if (!sides.includes(me) || !sides.some((a) => before.includes(a))) return `joins[${i}].on[${k}] must link ${me} to a view named before it`;
      }
    }
    has.set(kind, mine);
  }
  // Every column: a checked name, the alias form when there are joins, and only aliases the lookup has.
  const col = (where: string, v: unknown, forKinds: Kind[] = kinds): string | null => {
    const r = colRef(v);
    if (!r) return `${where} must be a column name`;
    if (joined && !r.alias) return `${where} must be ALIAS.COLUMN when there are joins`;
    if (r.alias && !order.includes(r.alias)) return `${where} names alias ${r.alias}, which isn't declared`;
    for (const k of forKinds) if (r.alias && !has.get(k)!.includes(r.alias)) return `${where} names alias ${r.alias}, ${onlyFor(r.alias)}`;
    return null;
  };
  const inKinds = (ks: Kind[]) => kinds.filter((k) => ks.includes(k));
  const ent = f.entity as Record<string, unknown>;
  // name is the name column of every kind that has no name column of its own (groupName, snlName)
  const entityKinds: Record<string, Kind[]> = { company: ["company"], group: ["group"], snl: ["snl"], groupName: ["group"], snlName: ["snl"],
    name: ["company", ...(ent.groupName === undefined ? ["group" as const] : []), ...(ent.snlName === undefined ? ["snl" as const] : [])] };
  for (const k of ["company", "group", "name", "groupName", "snl", "snlName"] as const) if (ent[k] !== undefined) { const p = col(`entity.${k}`, ent[k], inKinds(entityKinds[k])); if (p) return p; }
  for (const k of ["year", "value"] as const) { const p = col(k, f[k]); if (p) return p; }
  for (const k of ["line", "state", "item", "tag"] as const) if (f[k] !== undefined) { const p = col(k, f[k]); if (p) return p; }
  if (f.latest !== undefined) {
    const l = latestList(f), one = !Array.isArray(f.latest as unknown);
    if (!one && (l.length < 1 || l.length > 3)) return "latest must be a column, or a list of 1 to 3 columns";
    for (const [i, x] of l.entries()) {
      const at = one ? "latest" : `latest[${i}]`;
      if (!whenOk(x.when)) return `${at}.when ${WHEN_WORDS}`;
      const p = col(one ? at : at + (isObj((f.latest as unknown[])[i]) ? ".column" : ""), x.column, kinds.filter((k) => usedFor(x, k))); if (p) return p;
    }
  }
  if (f.where !== undefined && (!Array.isArray(f.where) || f.where.length > MAX_WHERE)) return `where must be a list of up to ${MAX_WHERE} conditions`;
  for (const [i, w] of (f.where ?? []).entries()) {
    const at = `where[${i}]`;
    if (!isObj(w)) return `${at} must be an object with column and one of ${OPS_WORDS}`;
    if (!whenOk(w.when)) return `${at}.when ${WHEN_WORDS}`;
    const p = col(`${at}.column`, w.column, kinds.filter((k) => usedFor(w, k))); if (p) return p;
    const ops = WHERE_OPS.filter((k) => w[k] !== undefined);
    if (ops.length !== 1) return `${at} needs exactly one of ${OPS_WORDS}`;
    const text = (v: unknown) => typeof v === "string" && v.length <= MAX_TEXT;
    const op = ops[0], v = w[op];
    if ((op === "equals" || op === "notEquals") && !text(v)) return `${at}.${op} must be text of up to ${MAX_TEXT} characters`;
    if (op === "startsWith" && !(text(v) && (v as string).length > 0)) return `${at}.startsWith must be text of 1 to ${MAX_TEXT} characters`;
    if (op === "in" && !(Array.isArray(v) && v.length >= 1 && v.length <= MAX_IN && v.every(text))) return `${at}.in must be a list of 1 to ${MAX_IN} texts of up to ${MAX_TEXT} characters`;
    if (op === "isNull" && typeof v !== "boolean") return `${at}.isNull must be true or false`;
    if (op === "month" && !(Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 12)) return `${at}.month must be a whole number from 1 to 12`;
  }
  if (f.plus !== undefined && (!Array.isArray(f.plus) || f.plus.length < 1 || f.plus.length > MAX_PLUS)) return `plus must be a list of 1 to ${MAX_PLUS} columns`;
  for (const [i, x] of (f.plus ?? []).entries()) { const p = col(`plus[${i}]`, x); if (p) return p; }
  if (f.stateStrip !== undefined && !(typeof f.stateStrip === "string" && f.stateStrip.length >= 1 && f.stateStrip.length <= MAX_TEXT)) return `stateStrip must be text of 1 to ${MAX_TEXT} characters`;
  if (f.sum !== undefined && typeof f.sum !== "boolean") return "sum must be true or false";
  if (f.distinct !== undefined && typeof f.distinct !== "boolean") return "distinct must be true or false";
  // Adding up after removing repeated rows would also drop real rows that happen to carry the same figures.
  if (f.sum && f.distinct) return "sum and distinct can't be used together: removing repeated rows before adding up would also drop real rows that happen to have the same figures";
  if (f.yearIsDate !== undefined && typeof f.yearIsDate !== "boolean") return "yearIsDate must be true or false";
  if (f.scale !== undefined && !(typeof f.scale === "number" && Number.isFinite(f.scale) && f.scale !== 0)) return "scale must be a number";
  return null;
}

/** Checks one field's mapping. Returns what is wrong, or null. Only checked names ever reach SQL. */
export function mapProblem(id: StatFieldId, m: unknown): string | null {
  const f = m as FieldMap, by = STAT_FIELDS.find((x) => x.id === id)!.by;
  if (!isObj(f)) return "not mapped";
  if (by === "line" && f.line === undefined) return "line must be a column name";
  if (by === "state" && f.state === undefined) return "state must be a column name";
  if (by === "item" && f.item === undefined) return "item must be a column name";
  // UNCONFIRMED: whether S&P's views hold premiums by state and line together is not known. A figure by state and
  // line only needs the mapping to name both columns; buildSql already selects LINE and STATE side by side.
  if (by === "state_line" && f.state === undefined) return "state must be a column name (a figure by state and line needs both a state and a line column)";
  if (by === "state_line" && f.line === undefined) return "line must be a column name (a figure by state and line needs both a state and a line column)";
  if (by !== "item" && f.tag !== undefined) return "tag is only for a figure by counterparty (one with an item column)";
  return shapeProblem(f);
}

/** Checks the optional loaded entry. Returns what is wrong, or null (also when there is none). */
export function loadedProblem(l: unknown): string | null {
  if (l === undefined) return null;
  if (!isObj(l)) return "loaded must be {view, at}";
  if (!ident(l.view)) return "loaded.view must be a view name (the same view in each schema, so no schema in front)";
  if (!ident(l.at)) return "loaded.at must be a column name";
  return null;
}

export function readMapping(doc: Record<string, unknown> | null): Mapping {
  const fields = doc && typeof doc.fields === "object" && doc.fields ? doc.fields as Mapping["fields"] : {};
  const out: Mapping = doc && doc.loaded !== undefined ? { fields, loaded: doc.loaded as LoadedMap } : { fields };
  if (doc && doc.companies !== undefined) out.companies = doc.companies as CompanyLookupMap;   // the optional company look-up
  return out;
}

export function fieldStatus(mapping: Mapping) {
  return STAT_FIELDS.map((f) => { const problem = mapProblem(f.id, mapping.fields[f.id]); return { ...f, mapped: problem === null, problem }; });
}

/** kind "snl": codes are S&P's SNL group keys (SNL groups and sub-groups), read through entity.snl. */
export type StatQuery = { kind: Kind; codes: string[]; fromYear: number; toYear: number };
export const SNL_KEYS_BAD = "Give 1 to 8 SNL group keys: S&P statutory entity keys such as GP1234567 (up to 3 letters, then up to 12 digits).";

export function parseStatQuery(b: Record<string, unknown>, thisYear: number): { ok: true; q: StatQuery; fields: StatFieldId[]; } | { ok: false; message: string } {
  const bad = (message: string) => ({ ok: false as const, message });
  const kind: Kind | null = b.kind === undefined ? "company" : (KINDS as readonly unknown[]).includes(b.kind) ? b.kind as Kind : null;
  if (!kind) return bad('kind must be "company", "group" or "snl".');
  const codes = Array.isArray(b.codes) ? [...new Set(b.codes.map((c) => kind === "snl" ? String(c).trim().toUpperCase() : String(c).trim()))] : [];
  if (!codes.length || codes.length > 8 || codes.some((c) => !codeOk(kind, c))) return bad(kind === "snl" ? SNL_KEYS_BAD : "Give 1 to 8 NAIC codes (numbers of up to 6 digits).");
  const toYear = b.toYear === undefined ? thisYear - 1 : Number(b.toYear), fromYear = b.fromYear === undefined ? toYear - 4 : Number(b.fromYear);
  if (!Number.isInteger(fromYear) || !Number.isInteger(toYear) || fromYear < 1990 || toYear > thisYear || fromYear > toYear || toYear - fromYear > 14) return bad("Years must be whole years, at most 15 at a time.");
  const all = STAT_FIELDS.map((f) => f.id) as StatFieldId[];
  const fields = b.fields === undefined ? [...DEFAULT_STAT_FIELDS] : Array.isArray(b.fields) && b.fields.every((f) => all.includes(f as StatFieldId)) ? [...new Set(b.fields as StatFieldId[])] : null;
  if (!fields || !fields.length) return bad(`fields must be from: ${all.join(", ")}.`);
  return { ok: true, q: { kind, codes, fromYear, toYear }, fields };
}

/** UNCONFIRMED until the mapping is filled in from Discover: turns one mapped field into a read-only SELECT.
    Every name comes from the checked mapping; every value the user typed is bound, never pasted into the SQL. */
export function buildSql(database: string, schema: string, m: FieldMap, q: StatQuery): { statement: string; bindings: Binding[] } | null {
  const s = figureSelect(database, schema, m, q.kind, q.codes, q.fromYear, q.toYear);
  return s && { statement: `${s.statement} ORDER BY 1, 3 LIMIT 20000`, bindings: s.bindings };
}

/** What a screen narrows one figure's read to (figureSelect with codes null): exactly these years, and the chosen
    states (with the mapping's stateStrip put back) and lines, as bindings on the mapping's own columns. */
type ScreenRead = { years: number[]; states?: string[]; lines?: string[];
  /** "plain": the name column as it is (with sum, its MAX, so it isn't grouped on); "none": no name is read. */
  name: "plain" | "none";
  /** A CTE whose CODE column limits the companies read: the mapping's company column IN (SELECT CODE FROM it). */
  within?: string };
/** buildSql's SELECT for one figure, without its ORDER BY and LIMIT. codes null leaves out the condition on the
    entity's code, so every company (or group) with rows in those years comes back: the Screener reads it that way,
    with a ScreenRead. Then rows with no code are left out, and the name never decides which rows latest keeps or
    what a sum is grouped on (the screen itself reduces rows to distinct code, year, line, state and value). */
function figureSelect(database: string, schema: string, m: FieldMap, kind: Kind, codes: string[] | null, fromYear: number, toYear: number, scr?: ScreenRead): { statement: string; bindings: Binding[] } | null {
  const q = { kind, codes: codes ?? [], fromYear, toYear };
  const entityRef = q.kind === "group" ? m.entity?.group : q.kind === "snl" ? m.entity?.snl : m.entity?.company;
  if (!entityRef || !ident(database) || !ident(schema) || shapeProblem(m)) return null;
  // Only names that passed the checks above are written in. An alias goes in double quotes, in upper case.
  const c = (ref: string) => { const r = colRef(ref)!; return r.alias ? `"${r.alias}".${r.col}` : r.col; };
  const from = (ref: string) => { const r = viewRef(ref)!; return `${database}.${r.schema ?? schema}.${r.view}`; };
  const entityCol = c(entityRef), year = m.yearIsDate ? `YEAR(${c(m.year)})` : c(m.year);
  // A group lookup uses only the joins and conditions for every lookup and those marked when: "group"; a company
  // or SNL group lookup likewise. So a company lookup never goes through a group's membership view.
  const joins = (m.joins ?? []).filter((j) => usedFor(j, q.kind)), conds = (m.where ?? []).filter((w) => usedFor(w, q.kind));
  const nameRef = q.kind === "group" ? m.entity.groupName ?? m.entity.name : q.kind === "snl" ? m.entity.snlName ?? m.entity.name : m.entity.name;
  const name = nameRef === undefined ? null : c(nameRef), line = m.line === undefined ? null : c(m.line), state = m.state === undefined ? null : c(m.state);
  const item = m.item === undefined ? null : c(m.item);
  // plus: value + each extra column of the same row, a null counted as zero; null when every one is null
  const adds = [m.value, ...(m.plus ?? [])].map(c);
  const value = adds.length === 1 ? adds[0] : `CASE WHEN ${adds.map((a) => `${a} IS NULL`).join(" AND ")} THEN NULL ELSE ${adds.map((a) => `COALESCE(${a}, 0)`).join(" + ")} END`;
  // in a screen the name takes no part in what makes a row distinct, in the grouping or in latest
  const nameCol = name === null || scr?.name === "none" ? "NULL" : scr && m.sum ? `MAX(${name})` : name;
  const cols = [`${m.distinct ? "DISTINCT " : ""}${entityCol} AS CODE`, `${nameCol} AS NAME`, `${year} AS YR`, `${line ?? "NULL"} AS LINE`, `${state ?? "NULL"} AS STATE`, `${m.sum ? `SUM(${value})` : value} AS VAL`];
  if (item !== null) cols.push(`${item} AS ITEM`);   // only fields by counterparty map an item column
  const tag = item !== null && m.tag !== undefined ? c(m.tag) : null;
  if (tag !== null) cols.push(`${tag} AS TAG`);      // and only they may map a tag column beside it
  let source = from(m.view) + (m.as === undefined ? "" : ` AS "${m.as.toUpperCase()}"`);
  for (const j of joins) source += ` ${j.kind === "left" ? "LEFT JOIN" : "JOIN"} ${from(j.view)} AS "${j.as.toUpperCase()}" ON ${j.on.map((o) => `${c(o.left)} = ${c(o.right)}`).join(" AND ")}`;
  const bindings: Binding[] = q.codes.map((code) => ({ type: "TEXT", value: code }));
  let where: string;
  if (scr && codes === null) {
    where = `${entityCol} IS NOT NULL AND ${year} IN (${scr.years.map(() => "?").join(", ")})${scr.within ? ` AND ${entityCol} IN (SELECT CODE FROM ${scr.within})` : ""}`;
    bindings.push(...scr.years.map((y) => ({ type: "FIXED" as const, value: String(y) })));
    if (scr.states?.length && state !== null) { where += ` AND ${state} IN (${scr.states.map(() => "?").join(", ")})`; bindings.push(...scr.states.map((v) => ({ type: "TEXT" as const, value: (m.stateStrip ?? "") + v }))); }
    if (scr.lines?.length && line !== null) { where += ` AND ${line} IN (${scr.lines.map(() => "?").join(", ")})`; bindings.push(...scr.lines.map((v) => ({ type: "TEXT" as const, value: v }))); }
  } else {
    where = `${codes === null ? "" : `${entityCol} IN (${q.codes.map(() => "?").join(", ")}) AND `}${year} BETWEEN ? AND ?`;
    bindings.push({ type: "FIXED", value: String(q.fromYear) }, { type: "FIXED", value: String(q.toYear) });
  }
  for (const w of conds) {
    const col = c(w.column);
    if (w.equals !== undefined) { where += ` AND ${col} = ?`; bindings.push({ type: "TEXT", value: w.equals }); }
    else if (w.notEquals !== undefined) { where += ` AND ${col} <> ?`; bindings.push({ type: "TEXT", value: w.notEquals }); }
    else if (w.in !== undefined) { where += ` AND ${col} IN (${w.in.map(() => "?").join(", ")})`; bindings.push(...w.in.map((v) => ({ type: "TEXT" as const, value: v }))); }
    else if (w.isNull !== undefined) where += ` AND ${col} ${w.isNull ? "IS NULL" : "IS NOT NULL"}`;
    else if (w.month !== undefined) { where += ` AND MONTH(${col}) = ?`; bindings.push({ type: "FIXED", value: String(w.month) }); }
    else if (w.startsWith !== undefined) { where += ` AND STARTSWITH(${col}, ?)`; bindings.push({ type: "TEXT", value: w.startsWith }); }
  }
  const latest = latestList(m).filter((x) => usedFor(x, q.kind)).map((x) => c(x.column as string));
  // sum: grouped by everything else selected (by position), and by the latest columns when there are any.
  const group = m.sum ? ` GROUP BY 1, ${scr ? "" : "2, "}3, 4, 5${item !== null ? ", 7" : ""}${tag !== null ? ", 8" : ""}${latest.map((l) => `, ${l}`).join("")}` : "";
  // Rows of each company stay apart in a group (or SNL group) lookup, when this lookup's chain has the company column.
  const aliases = [m.as, ...joins.map((j) => j.as)].filter((a): a is string => a !== undefined).map((a) => a.toUpperCase());
  const companyRef = m.entity.company === undefined ? null : colRef(m.entity.company)!;
  const company = !m.sum && companyRef && m.entity.company !== entityRef && (!companyRef.alias || aliases.includes(companyRef.alias)) ? c(m.entity.company!) : null;
  const keep = latest.length ? ` QUALIFY ROW_NUMBER() OVER (PARTITION BY ${[entityCol, company, scr ? null : name, year, line, state, item].filter((x) => x !== null).join(", ")} ORDER BY ${latest.map((l) => `${l} DESC`).join(", ")}) = 1` : "";
  return { statement: `SELECT ${cols.join(", ")} FROM ${source} WHERE ${where}${group}${keep}`, bindings };
}

// ---------- the Screener: every company that fits a description, in one statement ----------
// A screen names no company. It reads one figure of premium ("premium in view": direct premiums written, over the
// states and lines chosen) and a few one-number-a-year figures for every company, each through its own mapping in
// company mode exactly as buildSql reads it (figureSelect, without the code condition), reduces each to one row per
// company, joins them on the company code, filters, sorts and cuts. Nothing in it is saved anywhere.

/** The one-number-a-year figures a screen may filter on. The by-year totals profiles use; uw_gain and net_reserves
    are the two added here. */
export const SCREEN_FIGURES: StatFieldId[] = ["gpw", "npe", "surplus", "total_assets", "net_income", "combined_ratio", "loss_ratio", "loss_lae_ratio", "expense_ratio", "rbc_ratio", "roae", "uw_gain", "net_reserves"];
/** Shown on every row when mapped, filtered on or not. */
export const SCREEN_SHOWN: StatFieldId[] = ["surplus", "combined_ratio", "gpw"];
export const SCREEN_MAX_LIMIT = 500;
export type ScreenField = "premium" | "focus" | StatFieldId;
export type PremiumFigure = "dpw_by_line" | "dpw_by_state" | "dpw_by_state_line";
/** A checked request (parseScreen in screen.ts). Dollar bounds are in $M, ratio bounds, focus and growth in percent. */
export type ScreenRequest = {
  year: number; states: string[]; lines: string[];
  filters: { field: ScreenField; min: number | null; max: number | null }[];
  growth: { years: 1 | 3 | 5; min: number | null; max: number | null } | null;
  group: "any" | "in" | "none";
  sort: { by: string; dir: "asc" | "desc" };
  limit: number;
};
/** One column of the answer: what it is, the result column it is read from and the scale its figures are multiplied by. */
export type ScreenColumn = { id: string; label: string; unit: "usd" | "pct"; col: string; scale: number };
export type ScreenSql = { statement: string; bindings: Binding[]; premium: PremiumFigure; columns: ScreenColumn[]; group: boolean;
  /** The figure focus's total of direct premiums written comes from; null when premium in view is that total. */
  totalFrom: StatFieldId | null;
  /** Result columns counting, among the companies with premium in view (IN_VIEW), those whose rows give two figures
      where one is expected: for premium in view (ODD_P, those companies are left out) and each yearly figure (n/d). */
  checks: { col: string; id: StatFieldId }[];
  /** Figures shown on every row when mapped, left out because their mapping can't be screened. */
  left: { id: StatFieldId; why: string }[];
  /** The statement's result columns, in order: a result read by handle must have exactly these. */
  resultColumns: string[] };
export type ScreenRefusal = { problem: string; code: "not_mapped" | "fans_out" | "group" | "sql"; figure?: StatFieldId };

const labelOf = (id: StatFieldId) => STAT_FIELDS.find((f) => f.id === id)!.label;
/** Which figure is premium in view: by state and line with both chosen, by state or by line with one, and with
    neither the total of premiums by line (by state when by line isn't mapped). */
export function premiumFigure(mapping: Mapping, states: string[], lines: string[]): PremiumFigure {
  if (states.length && lines.length) return "dpw_by_state_line";
  if (states.length) return "dpw_by_state";
  if (lines.length) return "dpw_by_line";
  return mapProblem("dpw_by_line", mapping.fields.dpw_by_line) !== null && mapProblem("dpw_by_state", mapping.fields.dpw_by_state) === null ? "dpw_by_state" : "dpw_by_line";
}
/** Whether a figure's mapping can be read for every company and reduced to one figure a company a year. null when it can. */
export function screenFigureProblem(id: StatFieldId, m: FieldMap | undefined): ScreenRefusal | null {
  const label = labelOf(id), by = STAT_FIELDS.find((f) => f.id === id)!.by;
  if (!m || mapProblem(id, m) !== null) return { code: "not_mapped", figure: id, problem: `${label} isn't mapped to S&P's data yet, so a screen can't use it. A Corp Dev login can map it in Field set-up on the Statutory view.` };
  if (m.entity.company === undefined) return { code: "not_mapped", figure: id, problem: `${label} is mapped for group look-ups only (it has no company column), so a screen, which looks at companies, can't use it.` };
  // A figure of one number a year that also names a line, state or counterparty column gives several rows a company a
  // year: adding them up could count one figure several times, so it is refused rather than summed.
  const extra = by === "year" ? (["line", "state", "item"] as const).find((k) => m[k] !== undefined) : m.item !== undefined ? "item" : undefined;
  if (extra) return { code: "fans_out", figure: id, problem: `${label} can't be screened: its mapping names a ${extra} column, so it gives several rows for each company a year and can't be reduced to one figure. Check its mapping in Field set-up.` };
  return null;
}

/** Confirmed on live Snowflake for one state and one line (Nov 2026; CTEs, QUALIFY, scalar sub-selects, the summary row
    joined ON 1 = 1, NULLS LAST): turns the saved mapping and a checked screen into ONE read-only statement.
    - P_ROWS: premium in view, read by figureSelect from its mapping in company mode (the same view, joins, where,
      latest, distinct, sum, plus, yearIsDate as buildSql) with the chosen states and lines, the screen's year (and
      the growth year) and "code IS NOT NULL" in its own WHERE.
    - P_K, P: one row per company, year, line and state (identical rows and two spellings of a name count once; N
      counts the different figures), then per company. P_IN: the companies that can still be in the answer, with the
      bounds that depend on premium alone (premium in view, growth); a company whose premium rows disagree is left out.
    - T (the total for focus, premiums by line or else by state), each yearly figure (F0, F1, ...) and the group
      look-up (G) are read only for the companies in P_IN ("company IN (SELECT CODE FROM P_IN)" in each read's WHERE),
      with no name; a yearly figure whose rows disagree is none (n/d).
    - ALL_ROWS joins them onto P_IN, HITS applies the other filters, and one summary row (TOTAL, IN_VIEW, ODD_P and
      ODD_n) is joined to the sorted page, so it comes back however many companies match.
    Every request value, states and lines included, is a binding; names come only from the checked mapping. Bounds are
    compared in each figure's own units: a bound in $M or percent is divided by the mapping's scale.
    UNCONFIRMED still: that a wide screen (many states or lines, or none) finishes within the five minutes allowed. */
export function buildScreenSql(database: string, schema: string, mapping: Mapping, r: ScreenRequest): ScreenSql | ScreenRefusal {
  if (!ident(database) || !ident(schema)) return { code: "sql", problem: "SNOWFLAKE_DATABASE or SNOWFLAKE_SCHEMA isn't a valid name. Check those two secrets on Supabase." };
  const premium = premiumFigure(mapping, r.states, r.lines), pm = mapping.fields[premium];
  const pp = screenFigureProblem(premium, pm);
  if (pp) return pp;
  const filtered = r.filters.map((f) => f.field).filter((f): f is StatFieldId => f !== "premium" && f !== "focus");
  for (const id of filtered) { const p = screenFigureProblem(id, mapping.fields[id]); if (p) return p; }
  const left: { id: StatFieldId; why: string }[] = [];
  const shown = SCREEN_SHOWN.filter((id) => {
    if (filtered.includes(id)) return false;
    const p = screenFigureProblem(id, mapping.fields[id]);
    if (p && p.code === "fans_out") left.push({ id, why: p.problem });
    return !p;
  });
  const figs = [...filtered, ...shown];
  const sortable = ["premium", "focus", "name", "code", ...(r.growth ? ["growth"] : []), ...figs];
  if (!sortable.includes(r.sort.by)) return { code: "not_mapped", problem: `The screen can't be sorted by ${SCREEN_FIGURES.includes(r.sort.by as StatFieldId) ? labelOf(r.sort.by as StatFieldId).toLowerCase() : r.sort.by}: it isn't one of the columns this screen shows. Sort by premium in view, focus, name, code${r.growth ? ", growth" : ""} or a figure you filter on.` };
  const lookup = mapping.companies !== undefined && companiesMapped(mapping) && mapping.companies.groupCode !== undefined ? mapping.companies : null;
  if (r.group !== "any" && !lookup) return { code: "group", problem: "A screen can't choose by group: the company look-up with a NAIC group code column isn't mapped. A Corp Dev login can add it in Field set-up on the Statutory view." };

  const bindings: Binding[] = [];
  const fixed = (n: number) => { bindings.push({ type: "FIXED", value: String(n) }); return "?"; };
  const real = (n: number) => { bindings.push({ type: "REAL", value: String(n) }); return "?"; };
  const ctes: string[] = [];
  const add = (name: string, s: { statement: string; bindings: Binding[] }) => { ctes.push(`${name} AS (${s.statement})`); bindings.push(...s.bindings); };
  const rowsOf = (m: FieldMap, read: ScreenRead) => figureSelect(database, schema, { ...m, item: undefined, tag: undefined }, "company", null, r.year, r.year, read);

  // how a bound in $M or percent compares with a figure in its own units
  const scaleOf = (f: ScreenField) => (f === "premium" ? pm!.scale ?? 1 : f === "focus" ? 1 : mapping.fields[f]!.scale ?? 1);
  const unitOf = (f: ScreenField) => (f === "focus" ? "pct" : f === "premium" ? "usd" : STAT_FIELDS.find((x) => x.id === f)!.unit);
  const colOf = (f: string) => (f === "premium" ? "PREMIUM" : f === "focus" ? "FOCUS" : f === "growth" ? "GROWTH" : f === "name" ? "NAME" : f === "code" ? "CODE" : fcol(f as StatFieldId));
  const fcol = (id: StatFieldId) => `F_${id.toUpperCase()}`;
  const bounds = (conds: string[], col: string, min: number | null, max: number | null) => {
    if (min !== null) conds.push(`${col} >= ${real(min)}`);
    if (max !== null) conds.push(`${col} <= ${real(max)}`);
  };
  const boundsOf = (conds: string[], f: ScreenRequest["filters"][number], col: string) => {
    const scale = scaleOf(f.field), toUnits = (v: number | null) => (v === null ? null : (unitOf(f.field) === "usd" ? v * 1e6 : v) / scale);
    let lo = toUnits(f.min), hi = toUnits(f.max);
    if (scale < 0) [lo, hi] = [hi, lo];   // a negative scale turns the order round
    bounds(conds, col, lo, hi);
  };

  // premium in view: only the chosen states and lines, and only the screen's year (and the growth year), are read
  const back = r.growth ? r.year - r.growth.years : null;
  const pRows = rowsOf(pm!, { years: back === null ? [r.year] : [back, r.year], states: r.states, lines: r.lines, name: "plain" });
  if (!pRows) return { code: "sql", problem: "Premium in view couldn't be turned into a statement. Check its mapping." };
  add("P_ROWS", pRows);
  // one row for each company, year, line and state: identical rows (and two spellings of one name) count once; N is
  // how many different figures the rows give, and a company with N above 1 anywhere is left out
  ctes.push("P_K AS (SELECT CODE, YR, LINE, STATE, MAX(NAME) AS NAME, MAX(VAL) AS VAL, COUNT(DISTINCT VAL) AS N FROM P_ROWS GROUP BY CODE, YR, LINE, STATE)");
  const pCols = [`SUM(CASE WHEN YR = ${fixed(r.year)} THEN VAL END) AS V`];
  if (back !== null) pCols.push(`SUM(CASE WHEN YR = ${fixed(back)} THEN VAL END) AS PREV_V`);
  ctes.push(`P AS (SELECT CODE, MAX(NAME) AS NAME, ${pCols.join(", ")}, MAX(N) AS N FROM P_K GROUP BY CODE)`);
  // the companies that can still be in the answer: premium in view in the year, rows that agree, and the bounds that
  // depend on premium alone (premium in view, growth). Every other read is limited to these companies.
  const growthExpr = "CASE WHEN PREV_V > 0 THEN (V - PREV_V) / PREV_V * 100 END";
  const inConds = ["V IS NOT NULL", "N <= 1"];
  for (const f of r.filters) if (f.field === "premium") boundsOf(inConds, f, "V");
  if (r.growth) bounds(inConds, growthExpr, r.growth.min, r.growth.max);
  ctes.push(`P_IN AS (SELECT CODE, NAME, V${back !== null ? `, ${growthExpr} AS GROWTH` : ""} FROM P WHERE ${inConds.join(" AND ")})`);

  // the company's total direct premiums written, for focus: its own small read, unless premium in view is the total
  const narrowed = r.states.length > 0 || r.lines.length > 0;
  const totalFrom: StatFieldId | null = !narrowed ? null
    : !screenFigureProblem("dpw_by_line", mapping.fields.dpw_by_line) ? "dpw_by_line" : !screenFigureProblem("dpw_by_state", mapping.fields.dpw_by_state) ? "dpw_by_state" : premium;
  if (totalFrom) {
    const tm = mapping.fields[totalFrom]!, t = rowsOf(tm, { years: [r.year], name: "none", within: "P_IN" });
    if (!t) return { code: "sql", problem: "The total of direct premiums written couldn't be turned into a statement. Check its mapping." };
    add("T_ROWS", t);
    ctes.push("T_K AS (SELECT CODE, LINE, STATE, MAX(VAL) AS VAL, COUNT(DISTINCT VAL) AS N FROM T_ROWS GROUP BY CODE, LINE, STATE)");
    ctes.push("T AS (SELECT CODE, SUM(VAL) AS V, MAX(N) AS N FROM T_K GROUP BY CODE)");
  }

  // each figure of one number a year: its single value, or none (n/d) when the company's rows disagree
  for (const [i, id] of figs.entries()) {
    const s = rowsOf(mapping.fields[id]!, { years: [r.year], name: "none", within: "P_IN" });
    if (!s) return { code: "sql", problem: `${labelOf(id)} couldn't be turned into a statement. Check its mapping.`, figure: id };
    add(`F${i}_ROWS`, s);
    ctes.push(`F${i} AS (SELECT CODE, CASE WHEN COUNT(DISTINCT VAL) > 1 THEN NULL ELSE MAX(VAL) END AS V, COUNT(DISTINCT VAL) AS N FROM F${i}_ROWS GROUP BY CODE)`);
  }
  // groups, from the company look-up: a company whose rows name two group codes is in a group, but which is unknown
  if (lookup) {
    const g = companySelect(database, schema, lookup, null, "P_IN");
    if (!g) return { code: "sql", problem: "The company look-up couldn't be turned into a statement. Check it in Field set-up." };
    add("G_ROWS", g);
    ctes.push("G AS (SELECT CODE, MAX(NAME) AS NAME, CASE WHEN COUNT(DISTINCT GROUP_CODE) = 1 THEN MAX(GROUP_CODE) END AS GROUP_CODE, CASE WHEN COUNT(DISTINCT GROUP_CODE) = 1 THEN MAX(GROUP_NAME) END AS GROUP_NAME, COUNT(GROUP_CODE) AS IN_GROUP FROM G_ROWS GROUP BY CODE)");
  }

  // every company that can still be in the answer, its figures beside it
  const cols = ["P.CODE AS CODE", `${lookup ? "COALESCE(P.NAME, G.NAME)" : "P.NAME"} AS NAME`, "P.V AS PREMIUM",
    totalFrom ? `CASE WHEN T.N <= 1 AND T.V > 0 THEN (P.V * ${real(pm!.scale ?? 1)}) / (T.V * ${real(mapping.fields[totalFrom]!.scale ?? 1)}) * 100 END AS FOCUS` : "CASE WHEN P.V > 0 THEN 100 END AS FOCUS"];
  if (back !== null) cols.push("P.GROWTH AS GROWTH");
  for (const [i, id] of figs.entries()) cols.push(`F${i}.V AS ${fcol(id)}`);
  if (lookup) cols.push("G.GROUP_CODE AS GROUP_CODE", "G.GROUP_NAME AS GROUP_NAME", "G.IN_GROUP AS IN_GROUP");
  const joins = [...(totalFrom ? [" LEFT JOIN T ON T.CODE = P.CODE"] : []), ...figs.map((_, i) => ` LEFT JOIN F${i} ON F${i}.CODE = P.CODE`), ...(lookup ? [" LEFT JOIN G ON G.CODE = P.CODE"] : [])].join("");
  ctes.push(`ALL_ROWS AS (SELECT ${cols.join(", ")} FROM P_IN AS P${joins})`);

  // the other filters: a company with no figure is left out by a filter on it (a comparison with null is never true)
  const conds: string[] = [];
  for (const f of r.filters) if (f.field !== "premium") boundsOf(conds, f, colOf(f.field));
  if (r.group === "in") conds.push("IN_GROUP > 0");
  if (r.group === "none") conds.push("IN_GROUP = 0");   // a company the look-up doesn't list is left out either way
  ctes.push(`HITS AS (SELECT * FROM ALL_ROWS${conds.length ? ` WHERE ${conds.join(" AND ")}` : ""})`);

  // the summary: matches; companies with premium in view in the year read (before any bound); companies whose
  // premium rows disagree (left out, counted among all with premium in view); and for each yearly figure, the
  // companies among those still in the answer (P_IN) whose rows disagree (that figure n/d)
  const checks = [{ col: "ODD_P", id: premium as StatFieldId }, ...figs.map((id, i) => ({ col: `ODD_${i}`, id }))];
  ctes.push(`SUMMARY AS (SELECT (SELECT COUNT(*) FROM HITS) AS TOTAL, (SELECT COUNT(*) FROM P) AS IN_VIEW, (SELECT COUNT(*) FROM P WHERE N > 1) AS ODD_P${figs.map((_, i) => `, (SELECT COUNT(*) FROM F${i} WHERE N > 1) AS ODD_${i}`).join("")})`);
  const resultColumns = ["TOTAL", "IN_VIEW", ...checks.map((c) => c.col), "CODE", "NAME", "PREMIUM", "FOCUS", ...(back !== null ? ["GROWTH"] : []), ...figs.map(fcol), ...(lookup ? ["GROUP_CODE", "GROUP_NAME", "IN_GROUP"] : [])];
  // a negative scale turns the order of that figure round, so the direction asked for is kept
  const sortScale = ["premium", ...SCREEN_FIGURES].includes(r.sort.by) ? scaleOf(r.sort.by as ScreenField) : 1;
  const dir = (r.sort.dir === "asc") !== (sortScale < 0) ? "ASC" : "DESC", by = colOf(r.sort.by);
  const order = (t: string) => `${t}${by} ${dir} NULLS LAST, ${t}CODE`;
  const page = `SELECT * FROM HITS ORDER BY ${order("")} LIMIT ${fixed(r.limit)}`;
  const statement = `WITH ${ctes.join(", ")} SELECT S.*, R.* FROM SUMMARY AS S LEFT JOIN (${page}) AS R ON 1 = 1 ORDER BY ${order("R.")}`;

  const columns: ScreenColumn[] = [
    { id: "premium", label: "Premium in view", unit: "usd", col: "PREMIUM", scale: pm!.scale ?? 1 },
    { id: "focus", label: "Focus: premium in view as a share of all direct premiums written", unit: "pct", col: "FOCUS", scale: 1 },
    ...(back !== null ? [{ id: "growth", label: `Growth in premium in view over ${r.growth!.years} year${r.growth!.years === 1 ? "" : "s"}`, unit: "pct" as const, col: "GROWTH", scale: 1 }] : []),
    ...figs.map((id) => ({ id, label: labelOf(id), unit: STAT_FIELDS.find((x) => x.id === id)!.unit, col: fcol(id), scale: mapping.fields[id]!.scale ?? 1 })),
  ];
  return { statement, bindings, premium, totalFrom, columns, group: !!lookup, checks, left, resultColumns };
}

/** UNCONFIRMED until it runs: the distinct line names of premiums by line for one year, for the Screener's line
    picker. One statement, from the same SELECT a screen reads. */
export function buildLinesSql(database: string, schema: string, mapping: Mapping, year: number): { statement: string; bindings: Binding[] } | null {
  const m = mapping.fields.dpw_by_line;
  if (!ident(database) || !ident(schema) || screenFigureProblem("dpw_by_line", m)) return null;
  const s = figureSelect(database, schema, { ...m!, item: undefined, tag: undefined }, "company", null, year, year, { years: [year], name: "none" });
  return s && { statement: `SELECT DISTINCT LINE FROM (${s.statement}) AS L WHERE LINE IS NOT NULL ORDER BY 1 LIMIT 1000`, bindings: s.bindings };
}

// ---------- the company look-up: NAIC codes for S&P institution ids ----------
// Optional, top level in the saved mapping beside fields and loaded. It names the view (with any joins and
// conditions, in the same mapping language as a figure) where each S&P institution id has its NAIC company code, its
// name and, optionally, its NAIC group code and group name. Find by name uses it for companies the company list has
// with an institution id but no NAIC company code. Which view and columns S&P has is UNCONFIRMED here: it lives only
// in the owner's saved mapping.

/** institution, company and name are required; groupCode, groupName and latest (1 to 3 columns, the row with the
    highest value kept for each institution id and NAIC code, such as a "most recent" flag) are optional. joins and
    where are as for a figure, without when. */
export type CompanyLookupMap = {
  view: string; as?: string; joins?: JoinMap[]; where?: WhereMap[];
  institution: string; company: string; name: string; groupCode?: string; groupName?: string; latest?: string | string[];
};
const COMPANY_KEYS = ["view", "as", "joins", "where", "institution", "company", "name", "groupCode", "groupName", "latest"];
/** The most institution ids one look-up asks for: the most matches Find by name shows. */
export const MAX_CODE_IDS = 50;
/** The company look-up as a figure's mapping, so the same checks (shapeProblem) cover its names, joins and where. */
const lookupAsField = (c: CompanyLookupMap): FieldMap => ({
  view: c.view, as: c.as, joins: c.joins, where: c.where, entity: { company: c.institution, name: c.name },
  year: c.institution, value: c.company, line: c.groupCode, state: c.groupName, latest: c.latest,
});
/** shapeProblem's words for a figure, said in the company look-up's own words. */
const LOOKUP_WORDS: [RegExp, string][] = [[/^entity\.company\b/, "institution"], [/^entity\.name\b/, "name"], [/^value\b/, "company"], [/^year\b/, "institution"], [/^line\b/, "groupCode"], [/^state\b/, "groupName"]];

/** Checks the optional company look-up. Returns what is wrong, or null (also when there is none). */
export function companiesProblem(c: unknown): string | null {
  if (c === undefined) return null;
  if (!isObj(c)) return "companies must be {view, institution, company, name}, with joins, where, groupCode, groupName and latest when needed";
  const extra = Object.keys(c).find((k) => !COMPANY_KEYS.includes(k));
  if (extra) return `companies.${extra} isn't part of the company look-up. It takes ${COMPANY_KEYS.join(", ")}`;
  for (const k of ["institution", "company", "name"]) if (c[k] === undefined) return `companies.${k} must be a column name`;
  for (const k of ["joins", "where"] as const) {
    const list = c[k];
    if (Array.isArray(list)) for (const [i, x] of list.entries()) if (isObj(x) && x.when !== undefined) return `companies.${k}[${i}].when isn't used in the company look-up: leave it out`;
  }
  if (Array.isArray(c.latest) && c.latest.some((x) => typeof x !== "string")) return "companies.latest must be a column, or a list of 1 to 3 columns";
  const p = shapeProblem(lookupAsField(c as unknown as CompanyLookupMap));
  if (!p) return null;
  const said = LOOKUP_WORDS.reduce((t, [re, w]) => t.replace(re, w), p);
  return `companies.${said}`;
}
/** Whether the saved mapping has a company look-up that can be used. */
export const companiesMapped = (mapping: Mapping) => mapping.companies !== undefined && companiesProblem(mapping.companies) === null;

/** UNCONFIRMED until the owner maps it from Discover: the one statement that finds the NAIC codes of up to
    MAX_CODE_IDS institution ids. Every name comes from the checked mapping; the ids are bound, never pasted in. One
    row for each institution id and NAIC code it has (the latest columns pick the row kept), so two codes for one
    institution id both come back and the caller can say so. */
export function buildCompanySql(database: string, schema: string, m: CompanyLookupMap, ids: string[]): { statement: string; bindings: Binding[] } | null {
  if (!ids.length || ids.length > MAX_CODE_IDS || ids.some((i) => !/^[0-9]{1,12}$/.test(i))) return null;
  const s = companySelect(database, schema, m, ids);
  return s && { statement: `${s.statement} ORDER BY 1, 2 LIMIT 500`, bindings: s.bindings };
}

/** buildCompanySql's SELECT without its ORDER BY and LIMIT. ids null leaves out the condition on the institution id,
    so every company the look-up lists comes back: the Screener reads groups that way. */
function companySelect(database: string, schema: string, m: CompanyLookupMap, ids: string[] | null, within?: string): { statement: string; bindings: Binding[] } | null {
  if (!ident(database) || !ident(schema) || companiesProblem(m) !== null || m === undefined) return null;
  const c = (ref: string) => { const r = colRef(ref)!; return r.alias ? `"${r.alias}".${r.col}` : r.col; };
  const from = (ref: string) => { const r = viewRef(ref)!; return `${database}.${r.schema ?? schema}.${r.view}`; };
  const inst = c(m.institution), code = c(m.company);
  const cols = [`${inst} AS INST`, `${code} AS CODE`, `${c(m.name)} AS NAME`, `${m.groupCode === undefined ? "NULL" : c(m.groupCode)} AS GROUP_CODE`, `${m.groupName === undefined ? "NULL" : c(m.groupName)} AS GROUP_NAME`];
  let source = from(m.view) + (m.as === undefined ? "" : ` AS "${m.as.toUpperCase()}"`);
  for (const j of m.joins ?? []) source += ` ${j.kind === "left" ? "LEFT JOIN" : "JOIN"} ${from(j.view)} AS "${j.as.toUpperCase()}" ON ${j.on.map((o) => `${c(o.left)} = ${c(o.right)}`).join(" AND ")}`;
  const bindings: Binding[] = (ids ?? []).map((value) => ({ type: "TEXT", value }));
  let where = ids === null ? `${code} IS NOT NULL${within ? ` AND ${code} IN (SELECT CODE FROM ${within})` : ""}` : `${inst} IN (${ids.map(() => "?").join(", ")})`;
  for (const w of m.where ?? []) {
    const col = c(w.column);
    if (w.equals !== undefined) { where += ` AND ${col} = ?`; bindings.push({ type: "TEXT", value: w.equals }); }
    else if (w.notEquals !== undefined) { where += ` AND ${col} <> ?`; bindings.push({ type: "TEXT", value: w.notEquals }); }
    else if (w.in !== undefined) { where += ` AND ${col} IN (${w.in.map(() => "?").join(", ")})`; bindings.push(...w.in.map((v) => ({ type: "TEXT" as const, value: v }))); }
    else if (w.isNull !== undefined) where += ` AND ${col} ${w.isNull ? "IS NULL" : "IS NOT NULL"}`;
    else if (w.month !== undefined) { where += ` AND MONTH(${col}) = ?`; bindings.push({ type: "FIXED", value: String(w.month) }); }
    else if (w.startsWith !== undefined) { where += ` AND STARTSWITH(${col}, ?)`; bindings.push({ type: "TEXT", value: w.startsWith }); }
  }
  // NULLS LAST: an institution with no row in a left-joined view keeps its row, and a flag that is set wins.
  const latest = m.latest === undefined ? [] : (Array.isArray(m.latest) ? m.latest : [m.latest]).map(c);
  const keep = latest.length ? ` QUALIFY ROW_NUMBER() OVER (PARTITION BY ${inst}, ${code} ORDER BY ${latest.map((l) => `${l} DESC NULLS LAST`).join(", ")}) = 1` : "";
  return { statement: `SELECT DISTINCT ${cols.join(", ")} FROM ${source} WHERE ${where}${keep}`, bindings };
}

/** What the look-up found for one institution id. found: one NAIC company code. several: more than one, so none is
    chosen (codes lists them). none: S&P's statutory data has no code for it. known: the company list already had a
    code. unknown: the id isn't in the company list, so it wasn't looked up. */
export type CodeAnswer = { institutionId: string; status: "found" | "several" | "none" | "known" | "unknown"; naicCompanyCode: string | null; naicGroupCode: string | null; naicGroupName: string | null; codes?: string[] };
export const COMPANIES_NOT_MAPPED = "The company look-up isn't mapped, so NAIC codes can't be looked up on S&P's statutory data. A Corp Dev login can add it in Field set-up.";
/** How long the look-up may take: one statement, about ten seconds on S&P's views. */
export const CODES_WAIT_MS = 45_000;
/** How long "S&P has no code for this institution id" is kept before it is asked again. */
const NOCODE_DAYS = 30;
const digits = (v: unknown, n: number) => { const s = v === null || v === undefined ? "" : String(v).trim().replace(/\.0+$/, ""); return new RegExp(`^[0-9]{1,${n}}$`).test(s) ? s : null; };
const textOf = (v: unknown) => (v === null || v === undefined || typeof v === "object" ? null : String(v).trim() || null);

/** The rows of buildCompanySql read per institution id: one code is found (with the group, when one group code comes
    with it); two or more codes is several, and nothing is chosen, as guessing would put the wrong company's figures on
    the page; no code is none. */
export function readCodeRows(rows: Record<string, unknown>[], ids: string[]): Map<string, CodeAnswer> {
  const out = new Map<string, CodeAnswer>();
  for (const id of ids) {
    const mine = rows.filter((r) => digits(r.INST, 12) === id), codes = [...new Set(mine.map((r) => digits(r.CODE, 6)).filter((x): x is string => !!x))].sort();
    const base: CodeAnswer = { institutionId: id, status: "none", naicCompanyCode: null, naicGroupCode: null, naicGroupName: null };
    if (codes.length > 1) { out.set(id, { ...base, status: "several", codes: codes.slice(0, 5) }); continue; }
    if (!codes.length) { out.set(id, base); continue; }
    const withCode = mine.filter((r) => digits(r.CODE, 6) === codes[0]);
    const groups = [...new Set(withCode.map((r) => digits(r.GROUP_CODE, 6)).filter((x): x is string => !!x))];
    const group = groups.length === 1 ? groups[0] : null;
    const groupName = group ? withCode.map((r) => digits(r.GROUP_CODE, 6) === group ? textOf(r.GROUP_NAME) : null).find((x) => !!x) ?? null : null;
    out.set(id, { ...base, status: "found", naicCompanyCode: codes[0], naicGroupCode: group, naicGroupName: groupName ? groupName.slice(0, 200) : null });
  }
  return out;
}

/** The "codes" action: NAIC codes for companies the company list has with an institution id but no NAIC company
    code. Ids already holding a code, or answered "none" or "several" before (kept NOCODE_DAYS, and for this mapping
    only), need no statement; the rest go to Snowflake in ONE statement. Codes found are saved to the company list,
    only where the row has none (fillEntityCodes), so the next search needs no statement. sf is null when Snowflake
    isn't set up. */
export async function naicCodesFor(sf: Snowflake | null, db: Db, database: string, schema: string, mapping: Mapping, ids: string[], opts: { now: number; waitMs?: number }): Promise<{ results: CodeAnswer[]; asked: number; saved: number }> {
  if (!companiesMapped(mapping)) throw new SnowflakeError("not_mapped", COMPANIES_NOT_MAPPED);
  const list = db.entitiesByInstitution ? await db.entitiesByInstitution(ids) : [];
  const answers = new Map<string, CodeAnswer>();
  const ask: string[] = [];
  const mapHash = await shortHash(JSON.stringify(mapping.companies));
  const markId = async (id: string) => "discover:nocode." + await shortHash(JSON.stringify([id, mapHash]));
  await Promise.all(ids.map(async (id) => {
    const rows = list.filter((e) => String(e.institutionId ?? "").trim() === id);
    const coded = rows.find((e) => digits(e.naicCompanyCode, 6));
    const none: CodeAnswer = { institutionId: id, status: "unknown", naicCompanyCode: null, naicGroupCode: null, naicGroupName: null };
    if (!rows.length) { answers.set(id, none); return; }
    if (coded) { answers.set(id, { ...none, status: "known", naicCompanyCode: digits(coded.naicCompanyCode, 6), naicGroupCode: digits(coded.naicGroupCode, 6), naicGroupName: textOf(coded.naicGroupName) }); return; }
    const mark = await db.getStore(await markId(id));
    const d = mark?.doc as { status?: unknown; codes?: unknown } | undefined;
    if (mark && opts.now - Date.parse(mark.fetched_at) < NOCODE_DAYS * 86_400_000 && (d?.status === "none" || d?.status === "several")) {
      answers.set(id, { ...none, status: d.status, ...(d.status === "several" && Array.isArray(d.codes) ? { codes: d.codes.map(String).slice(0, 5) } : {}) });
      return;
    }
    ask.push(id);
  }));
  let saved = 0;
  if (ask.length) {
    if (!sf) throw new SnowflakeError("not_configured", SNOWFLAKE_NOT_CONFIGURED);
    ask.sort();
    const sql = buildCompanySql(database, schema, mapping.companies!, ask);
    if (!sql) throw new SnowflakeError("sql", "SNOWFLAKE_DATABASE or SNOWFLAKE_SCHEMA isn't a valid name. Check those two secrets on Supabase.");
    const res = await sf.query(sql.statement, sql.bindings, opts.waitMs ?? CODES_WAIT_MS);
    const read = readCodeRows(res.rows, ask);
    for (const [id, a] of read) answers.set(id, a);
    const fills = [...read.values()].filter((a) => a.status === "found").map((a) => ({ institutionId: a.institutionId, naicCompanyCode: a.naicCompanyCode!, naicGroupCode: a.naicGroupCode, naicGroupName: a.naicGroupName }));
    if (fills.length && db.fillEntityCodes) saved = await db.fillEntityCodes(fills);
    await Promise.all([...read.values()].filter((a) => a.status !== "found").map(async (a) =>
      db.putStore({ id: await markId(a.institutionId), kind: "discover", label: `no NAIC code ${a.institutionId}`, doc: { status: a.status, ...(a.codes ? { codes: a.codes } : {}) } })));
  }
  return { results: ids.map((id) => answers.get(id)!), asked: ask.length, saved };
}

// ---------- SNL groups and sub-groups: whether they can be looked up, and finding one by name ----------
// S&P keeps its own groupings beside the NAIC ones: SNL groups and the sub-groups under them, each with its own key and,
// where S&P has them, its own consolidated statutory figures (intercompany pooling taken out, so not a sum of the
// members). A figure mapped with entity.snl can be looked up by that key (kind "snl"), whether the key sits on the
// figures' view or on a membership view joined with when: "snl"; with entity.snlName too, an SNL group can be found by
// name. Which views and columns hold them is UNCONFIRMED here: it lives only in the owner's saved mapping, and S&P may
// have to add them to the share first (nothing in the code changes when it does).

/** mapped: some figure that can be used has entity.snl, so the page offers "SNL group"; find: one of those also has
    entity.snlName, so SNL groups can be found by name (findSnlGroups); fields: how many figures have entity.snl. */
export function snlStatus(mapping: Mapping): { mapped: boolean; find: boolean; fields: number } {
  const ok = snlFields(mapping);
  return { mapped: ok.length > 0, find: ok.some((id) => mapping.fields[id]!.entity.snlName !== undefined), fields: ok.length };
}
/** snlStatus, and list: whether the company list was loaded with SNL group columns, so SNL groups can be found by
    name there at no Snowflake cost. */
export async function snlStatusWith(mapping: Mapping, db: Db): Promise<{ mapped: boolean; find: boolean; list: boolean; fields: number }> {
  const s = snlStatus(mapping);
  let list = false;
  try { list = db.hasSnlGroups ? await db.hasSnlGroups() : false; } catch { /* the name search says so when it is used */ }
  return { mapped: s.mapped, find: s.find, list, fields: s.fields };
}
/** The figures that can be used and have an SNL group key column, in the order the app lists figures. */
function snlFields(mapping: Mapping): StatFieldId[] {
  return STAT_FIELDS.map((f) => f.id as StatFieldId).filter((id) => { const m = mapping.fields[id]; return !!m && mapProblem(id, m) === null && m.entity.snl !== undefined; });
}
/** The figure whose mapping a name search reads: the first one a year with both SNL columns, else the first with both. */
function snlFindField(mapping: Mapping): FieldMap | null {
  const ids = snlFields(mapping).filter((id) => mapping.fields[id]!.entity.snlName !== undefined);
  const id = ids.find((x) => STAT_FIELDS.find((f) => f.id === x)!.by === "year") ?? ids[0];
  return id ? mapping.fields[id]! : null;
}
/** The most SNL groups one name search gives, and how many years back it looks for them. */
export const SNL_FIND_MAX = 25, SNL_FIND_YEARS = 15;
/** How long a name search is kept before it is asked of Snowflake again. */
const SNL_FIND_DAYS = 7;
/** How long a name search may take: one statement, about ten seconds on S&P's views. */
export const SNL_FIND_WAIT_MS = 45_000;
export const SNL_FIND_NOT_MAPPED = "SNL groups can't be found by name yet: the company list has no SNL group columns, and no figure in the mapping has an SNL group key column (entity.snl) with its name column (entity.snlName). Load the company list with its SNL group and subgroup columns (README, step 2a), or a Corp Dev login can map the columns in Field set-up on the Statutory view.";
export const SNL_NOT_MAPPED = "SNL groups and sub-groups can't be looked up: no figure in the mapping has an SNL group key column (entity.snl). A Corp Dev login can add it in Field set-up on the Statutory view.";
/** What a name search may be: part of a name (2 to 60 characters, one line) or an SNL group key. null when it can't be used. */
export function snlFindQuery(v: unknown): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const q = String(v).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").replace(/\s+/g, " ").trim();
  return q.length >= 2 && q.length <= 60 ? q : null;
}

/** UNCONFIRMED until the owner maps entity.snl and entity.snlName: the one statement that finds SNL groups whose name
    contains q (case ignored), or whose key is q when q is an SNL key, among those with rows for the figure in the
    last SNL_FIND_YEARS years. It reads the figure's own view, joins (those for SNL group lookups) and conditions, so
    every group it finds has that figure. One row per key: its name (the largest when it changed) and the latest year.
    q is bound, never written into the SQL; %, _ and ! in it are matched as themselves (! is the escape). */
export function buildSnlFindSql(database: string, schema: string, m: FieldMap, q: string, thisYear: number): { statement: string; bindings: Binding[] } | null {
  if (!ident(database) || !ident(schema) || shapeProblem(m) || m.entity.snl === undefined || m.entity.snlName === undefined || snlFindQuery(q) !== q) return null;
  const c = (ref: string) => { const r = colRef(ref)!; return r.alias ? `"${r.alias}".${r.col}` : r.col; };
  const from = (ref: string) => { const r = viewRef(ref)!; return `${database}.${r.schema ?? schema}.${r.view}`; };
  const key = c(m.entity.snl), name = c(m.entity.snlName), year = m.yearIsDate ? `YEAR(${c(m.year)})` : c(m.year);
  let source = from(m.view) + (m.as === undefined ? "" : ` AS "${m.as.toUpperCase()}"`);
  for (const j of (m.joins ?? []).filter((j) => usedFor(j, "snl"))) source += ` ${j.kind === "left" ? "LEFT JOIN" : "JOIN"} ${from(j.view)} AS "${j.as.toUpperCase()}" ON ${j.on.map((o) => `${c(o.left)} = ${c(o.right)}`).join(" AND ")}`;
  const isKey = snlKey(q);
  const bindings: Binding[] = [{ type: "TEXT", value: `%${q.replace(/[!%_]/g, (ch) => "!" + ch)}%` }];
  if (isKey) bindings.push({ type: "TEXT", value: isKey });
  bindings.push({ type: "FIXED", value: String(thisYear - SNL_FIND_YEARS) }, { type: "FIXED", value: String(thisYear) });
  let where = `${key} IS NOT NULL AND (${name} ILIKE ? ESCAPE '!'${isKey ? ` OR ${key} = ?` : ""}) AND ${year} BETWEEN ? AND ?`;
  for (const w of (m.where ?? []).filter((w) => usedFor(w, "snl"))) {
    const col = c(w.column);
    if (w.equals !== undefined) { where += ` AND ${col} = ?`; bindings.push({ type: "TEXT", value: w.equals }); }
    else if (w.notEquals !== undefined) { where += ` AND ${col} <> ?`; bindings.push({ type: "TEXT", value: w.notEquals }); }
    else if (w.in !== undefined) { where += ` AND ${col} IN (${w.in.map(() => "?").join(", ")})`; bindings.push(...w.in.map((v) => ({ type: "TEXT" as const, value: v }))); }
    else if (w.isNull !== undefined) where += ` AND ${col} ${w.isNull ? "IS NULL" : "IS NOT NULL"}`;
    else if (w.month !== undefined) { where += ` AND MONTH(${col}) = ?`; bindings.push({ type: "FIXED", value: String(w.month) }); }
    else if (w.startsWith !== undefined) { where += ` AND STARTSWITH(${col}, ?)`; bindings.push({ type: "TEXT", value: w.startsWith }); }
  }
  return { statement: `SELECT ${key} AS CODE, MAX(${name}) AS NAME, MAX(${year}) AS YR FROM ${source} WHERE ${where} GROUP BY ${key} ORDER BY 2, 1 LIMIT ${SNL_FIND_MAX + 1}`, bindings };
}

/** One SNL group or sub-group found: level "group" or "subgroup" (from the company list's columns; from Snowflake, from
    the name, which S&P ends "(SNL ... Subgroup)" for a sub-group), members: how many companies in the company list
    are in it (null from Snowflake), latestYear: the latest year S&P has the figure for (null from the company list). */
export type SnlMatch = { key: string; name: string | null; level: "group" | "subgroup"; members: number | null; latestYear: number | null };
/** source "list": found in the company list (no Snowflake cost); "snowflake": through the mapping's name column. */
export type SnlFindAnswer = { q: string; matches: SnlMatch[]; more: boolean; source: "list" | "snowflake"; fetchedAt: string; fromStore: boolean };
const levelOfName = (name: string | null): "group" | "subgroup" => (name && /\bsub-?\s?group\b/i.test(name) ? "subgroup" : "group");

/** The SNL groups and sub-groups that companies of the company list belong to (their snlGroupKey and snlGroupName,
    snlSubgroupKey and snlSubgroupName), whose name contains q (case ignored) or whose key is q, once each with how
    many companies are in it, groups and sub-groups alike, sorted by name. Pure: no I/O. */
export function snlGroupsFromList(entities: Entity[], q: string): { matches: SnlMatch[]; more: boolean } {
  const want = q.toLowerCase(), key = snlKey(q);
  const found = new Map<string, { name: string | null; level: "group" | "subgroup"; members: Set<string> }>();
  for (const e of entities) {
    const who = String(e.spStatEntityId ?? e.companyId ?? e.institutionId ?? e.naicCompanyCode ?? e.companyName ?? "").toUpperCase();
    for (const [level, k, n] of [["group", e.snlGroupKey, e.snlGroupName], ["subgroup", e.snlSubgroupKey, e.snlSubgroupName]] as const) {
      const id = snlKey(k), name = textOf(n);
      if (!id || !(id === key || (name && name.toLowerCase().includes(want)))) continue;
      const g = found.get(id) ?? { name: null, level, members: new Set<string>() };
      if (!g.name && name) g.name = name.slice(0, 200);
      g.members.add(who);
      found.set(id, g);
    }
  }
  const all = [...found].map(([k, g]) => ({ key: k, name: g.name, level: g.level, members: g.members.size, latestYear: null }))
    .sort((a, b) => (a.name ?? a.key).localeCompare(b.name ?? b.key) || a.key.localeCompare(b.key));
  return { matches: all.slice(0, SNL_FIND_MAX), more: all.length > SNL_FIND_MAX };
}

/** The "snl-find" action: SNL groups and sub-groups by name (or key). The company list first, when it was loaded with
    its SNL group columns (scripts/companies.mjs): no Snowflake cost. Otherwise Snowflake through the mapping, in ONE
    statement, each search saved for SNL_FIND_DAYS (and for this mapping only), so asking again costs nothing. sf is
    null when Snowflake isn't set up. */
export async function findSnlGroups(sf: Snowflake | null, db: Db, database: string, schema: string, mapping: Mapping, q: string, opts: { now: number; refresh?: boolean; waitMs?: number }): Promise<SnlFindAnswer> {
  const listed = db.entitiesInSnlGroup ? snlGroupsFromList(await db.entitiesInSnlGroup(q, 1000), q) : { matches: [], more: false };
  const m = snlFindField(mapping), at = new Date(opts.now).toISOString();
  if (listed.matches.length || !m) {
    if (!listed.matches.length && !(db.hasSnlGroups && await db.hasSnlGroups())) throw new SnowflakeError("not_mapped", SNL_FIND_NOT_MAPPED);
    return { q, ...listed, source: "list", fetchedAt: at, fromStore: false };
  }
  const thisYear = new Date(opts.now).getUTCFullYear();
  const id = "discover:snl." + await shortHash(JSON.stringify(["snl-find", q.toLowerCase(), thisYear, m]));
  const saved = opts.refresh ? null : await db.getStore(id);
  if (saved && opts.now - Date.parse(saved.fetched_at) < SNL_FIND_DAYS * 86_400_000) {
    const d = saved.doc as Partial<SnlFindAnswer>;
    if (Array.isArray(d.matches)) return { q, matches: d.matches, more: d.more === true, source: "snowflake", fetchedAt: saved.fetched_at, fromStore: true };
  }
  if (!sf) throw new SnowflakeError("not_configured", SNOWFLAKE_NOT_CONFIGURED);
  const sql = buildSnlFindSql(database, schema, m, q, thisYear);
  if (!sql) throw new SnowflakeError("sql", "SNOWFLAKE_DATABASE or SNOWFLAKE_SCHEMA isn't a valid name. Check those two secrets on Supabase.");
  const res = await sf.query(sql.statement, sql.bindings, opts.waitMs ?? SNL_FIND_WAIT_MS);
  const seen = new Set<string>(), matches: SnlMatch[] = [];
  for (const r of res.rows) {
    const key = snlKey(r.CODE);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const yr = Number(r.YR), name = textOf(r.NAME);
    matches.push({ key, name: name ? name.slice(0, 200) : null, level: levelOfName(name), members: null, latestYear: Number.isInteger(yr) && yr >= 1900 && yr <= 2200 ? yr : null });
  }
  const more = matches.length > SNL_FIND_MAX || res.truncated;
  const doc = { matches: matches.slice(0, SNL_FIND_MAX), more };
  await db.putStore({ id, kind: "discover", label: `SNL groups "${q.slice(0, 60)}"`, doc });
  return { q, ...doc, source: "snowflake", fetchedAt: at, fromStore: false };
}

export type StatRow = { code: string; year: number; line: string | null; state: string | null; value: number | null; item?: string | null; tag?: string | null };
export type StatField = { id: StatFieldId; label: string; unit: "usd" | "pct"; by: "year" | "line" | "state" | "item" | "state_line"; mapped: boolean; error: string | null; rows: StatRow[] };
export type StatResult = {
  kind: Kind; codes: string[]; fromYear: number; toYear: number;
  entities: { code: string; name: string | null }[]; fields: StatField[]; loaded: { view: string; at: string }[]; truncated: boolean; source: string;
  /** "schema" when loaded lists schemas and their run dates (the mapping's loaded entry), not views from LOADTRACKER. */
  loadedBy?: "schema";
};

const bareName = (v: string) => v.replace(/^"|"$/g, "");
/** The name as Snowflake stores it: exactly as written when it is in double quotes, otherwise upper case. */
export const storedName = (v: string) => (/^".*"$/.test(v) ? bareName(v) : v.toUpperCase());

/** How many figures' statements run at once: each is a join across big shared views that takes several seconds, so
    one after another they don't fit in one function call. Eight: Snowflake's usual limit of statements running at
    once on one warehouse (more would only queue). A full profile asks for about 50 figures. */
export const STAT_POOL = 8;
/** A statement isn't started with less time than this left in the call: it would only be cancelled. */
export const STAT_MIN_MS = 8_000;
/** Every figure that didn't fit in the time starts with this; savedOrFreshStatutory counts them as still to come. */
export const NOT_RUN_PREFIX = "Not run:";
export const NOT_RUN = `${NOT_RUN_PREFIX} the query ran out of time. Run it again, or ask for fewer fields.`;
const notRun = (f: StatField) => !!f.error?.startsWith(NOT_RUN_PREFIX);

/** One figure as it came back: its field, the entity names its rows carried, whether it was cut at the row limit,
    and where it was read from (the main view for LOADTRACKER, every schema for the run-date view). */
export type FigurePart = { field: StatField; names: Record<string, string>; truncated: boolean; view: string | null; schemas: string[] };

/** Runs jobs at most n at a time; the answers keep the jobs' order. A job that throws stops new ones from starting;
    those already running are waited for (their own failures are dropped), then the first error is thrown. */
async function inPool<T>(n: number, jobs: (() => Promise<T>)[]): Promise<T[]> {
  const out: T[] = new Array(jobs.length);
  let next = 0, failed: { e: unknown } | null = null;
  const worker = async () => {
    while (!failed && next < jobs.length) {
      const i = next++;
      try { out[i] = await jobs[i](); } catch (e) { if (!failed) failed = { e }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, worker));
  if (failed) throw (failed as { e: unknown }).e;
  return out;
}

/** Each requested field as one Snowflake statement, STAT_POOL at a time, in the order asked. A figure that runs out
    of time (Snowflake's 408, or a statement given up on) is that figure's NOT_RUN, as is one that would start with
    less than STAT_MIN_MS left; sign-in, set-up, network and busy failures stop the whole query. */
async function runFigures(sf: Snowflake, database: string, schema: string, mapping: Mapping, q: StatQuery, fields: StatFieldId[], time?: { deadline: number; now: () => number }): Promise<FigurePart[]> {
  const parts: FigurePart[] = new Array(fields.length), jobs: (() => Promise<void>)[] = [];
  const part = (field: StatField): FigurePart => ({ field, names: {}, truncated: false, view: null, schemas: [] });
  for (const [i, id] of fields.entries()) {
    const meta = STAT_FIELDS.find((f) => f.id === id)!;
    const m = mapping.fields[id];
    const problem = mapProblem(id, m);
    const base = { id, label: meta.label, unit: meta.unit, by: meta.by };
    if (problem || !m) { parts[i] = part({ ...base, mapped: false, error: null, rows: [] }); continue; }
    const sql = buildSql(database, schema, meta.by === "item" ? m : { ...m, item: undefined, tag: undefined }, q);
    if (!sql) {
      const error = !ident(database) || !ident(schema) ? "SNOWFLAKE_DATABASE or SNOWFLAKE_SCHEMA isn't a valid name. Check those two secrets on Supabase."
        : q.kind === "snl" ? "This field has no SNL group column mapped (entity.snl), so it can't be looked up by SNL group key."
        : `This field has no ${q.kind} column mapped, so it can't be looked up by ${q.kind} code.`;
      parts[i] = part({ ...base, mapped: false, error, rows: [] });
      continue;
    }
    jobs.push(async () => {
      // A function call may only run so long: fields that don't fit are reported, not left hanging.
      const left = time ? time.deadline - time.now() : Infinity;
      if (left < STAT_MIN_MS) { parts[i] = part({ ...base, mapped: true, error: NOT_RUN, rows: [] }); return; }
      try {
        const res = await sf.query(sql.statement, sql.bindings, Math.min(100_000, left));
        const names: Record<string, string> = {};
        const rows: StatRow[] = res.rows.map((r) => {
          const code = String(r.CODE ?? "").trim(), raw = r.VAL === null || r.VAL === "" ? NaN : Number(r.VAL);
          if (r.NAME && q.codes.includes(code) && !names[code]) names[code] = String(r.NAME);
          const row: StatRow = { code, year: Number(r.YR), line: r.LINE === null ? null : String(r.LINE), state: r.STATE === null ? null : String(r.STATE), value: Number.isFinite(raw) ? Math.round(raw * (m.scale ?? 1) * 1e6) / 1e6 : null };
          if (m.stateStrip && row.state !== null && row.state.startsWith(m.stateStrip)) row.state = row.state.slice(m.stateStrip.length);   // "Reported:FL" -> "FL"
          if (meta.by === "item") row.item =r.ITEM === null || r.ITEM === undefined ? null : String(r.ITEM);
          if (meta.by === "item" && m.tag !== undefined) row.tag = r.TAG === null || r.TAG === undefined ? null : String(r.TAG);
          return row;
        }).filter((r) => Number.isInteger(r.year));
        parts[i] = {
          field: { ...base, mapped: true, error: null, rows }, names, truncated: res.truncated,
          view: bareName(viewRef(m.view)?.view ?? m.view),   // LOADTRACKER names a view without its schema
          schemas: [m.view, ...(m.joins ?? []).map((j) => j.view)].map((v) => viewRef(v)?.schema ?? schema),
        };
      } catch (e) {
        // Sign-in and set-up failures stop the whole query; a field whose SQL fails, or that runs out of time, is
        // reported on its own.
        if (e instanceof SnowflakeError && e.code === "timeout") { parts[i] = part({ ...base, mapped: true, error: NOT_RUN, rows: [] }); return; }
        if (!(e instanceof SnowflakeError) || e.code !== "sql") throw e;
        parts[i] = part({ ...base, mapped: true, error: `${e.message.replace(/[.\s]*$/, ".")} Check this field's mapping.`, rows: [] });
      }
    });
  }
  await inPool(STAT_POOL, jobs);
  return parts;
}

/** The answer from its figures, in the order given: names, truncated and the run dates of every view or schema used. */
async function assemble(sf: Snowflake, database: string, schema: string, mapping: Mapping, q: StatQuery, parts: FigurePart[]): Promise<StatResult> {
  const names = new Map<string, string | null>(q.codes.map((c) => [c, null]));
  const views = new Set<string>(), schemasUsed = new Set<string>();
  let truncated = false;
  for (const p of parts) {
    truncated ||= p.truncated;
    for (const [code, name] of Object.entries(p.names)) if (names.has(code) && !names.get(code)) names.set(code, name);
    if (p.view !== null) views.add(p.view);
    for (const s of p.schemas) schemasUsed.add(s);
  }
  // With a loaded entry, the run date of each schema a figure came from; without one, LOADTRACKER as before.
  const bySchema = mapping.loaded !== undefined && loadedProblem(mapping.loaded) === null;
  return {
    ...q, entities: q.codes.map((code) => ({ code, name: names.get(code) ?? null })), fields: parts.map((p) => p.field),
    loaded: bySchema ? (schemasUsed.size ? await loadedBySchema(sf, database, mapping.loaded!, [...schemasUsed]) : []) : views.size ? await loadedAt(sf, database, schema, [...views]) : [],
    ...(bySchema ? { loadedBy: "schema" as const } : {}), truncated,
    source: "S&P Global Market Intelligence, SNL Insurance Regulatory Data (Snowflake)",
  };
}

/** Runs each requested field as one Snowflake statement (several at once) and shapes the rows for the page and for Claude. */
export async function runStatutory(sf: Snowflake, database: string, schema: string, mapping: Mapping, q: StatQuery, fields: StatFieldId[], time?: { deadline: number; now: () => number }): Promise<StatResult> {
  return assemble(sf, database, schema, mapping, q, await runFigures(sf, database, schema, mapping, q, fields, time));
}

/** UNCONFIRMED: S&P's run-date view and column are whatever the mapping's loaded entry names. For each schema, the
    latest date in that schema's view, one small statement per schema, in name order. Entries keep the {view, at}
    shape, with the schema's name as view. A failure here never fails the query: that schema is left out. */
export async function loadedBySchema(sf: Snowflake, database: string, loaded: LoadedMap, schemas: string[]): Promise<{ view: string; at: string }[]> {
  if (!ident(database) || loadedProblem(loaded) !== null) return [];
  const seen = new Map<string, string>();
  for (const s of schemas) if (ident(s) && !seen.has(storedName(s))) seen.set(storedName(s), s);
  // several at once (STAT_POOL), answered in name order
  const found = await inPool(STAT_POOL, [...seen].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, s]) => async () => {
    try {
      const res = await sf.query(`SELECT MAX(${loaded.at}) AS AT FROM ${database}.${s}.${loaded.view}`, [], 15_000);
      const at = res.rows[0]?.AT;
      return at ? { view: name, at: String(at) } : null;
    } catch { return null; /* this schema's date is left out */ }
  }));
  return found.filter((x): x is { view: string; at: string } => x !== null);
}

/** When S&P last loaded each view, from LOADTRACKER. A failure here never fails the query. */
export async function loadedAt(sf: Snowflake, database: string, schema: string, views: string[]): Promise<{ view: string; at: string }[]> {
  if (!ident(database) || !ident(schema) || !views.length) return [];
  try {
    const res = await sf.query(
      `SELECT TABLENAME, MAX(LASTTABLEUPDATETIME) AS AT FROM ${database}.${schema}.LOADTRACKER WHERE UPPER(TABLENAME) IN (${views.map(() => "?").join(", ")}) GROUP BY TABLENAME ORDER BY 1`,
      views.map((v) => ({ type: "TEXT" as const, value: v.toUpperCase() })));
    return res.rows.filter((r) => r.TABLENAME && r.AT).map((r) => ({ view: String(r.TABLENAME), at: String(r.AT) }));
  } catch { return []; }
}

// ---------- discovery ----------
// INFORMATION_SCHEMA lists only what the role can see. It needs a running warehouse, so each call costs at
// least a minute of warehouse time. Filters keep the answer small (Snowflake refuses unselective queries).

export async function discoverViews(sf: Snowflake, database: string, schema: string, like?: string) {
  if (!ident(database)) throw new SnowflakeError("sql", "SNOWFLAKE_DATABASE isn't a valid name.");
  const bindings: Binding[] = [{ type: "TEXT", value: storedName(schema) }];
  let where = "TABLE_SCHEMA = ?";
  if (like) { where += " AND TABLE_NAME ILIKE ?"; bindings.push({ type: "TEXT", value: `%${like.replace(/%/g, "")}%` }); }
  const res = await sf.query(`SELECT TABLE_NAME, TABLE_TYPE, COMMENT FROM ${database}.INFORMATION_SCHEMA.TABLES WHERE ${where} ORDER BY TABLE_NAME LIMIT 5000`, bindings);
  return { views: res.rows.map((r) => ({ name: String(r.TABLE_NAME), type: String(r.TABLE_TYPE ?? ""), comment: r.COMMENT ?? null })), truncated: res.truncated || res.rows.length >= 5000 };
}

export async function discoverColumns(sf: Snowflake, database: string, schema: string, view: string) {
  if (!ident(database)) throw new SnowflakeError("sql", "SNOWFLAKE_DATABASE isn't a valid name.");
  const res = await sf.query(
    `SELECT COLUMN_NAME, DATA_TYPE, ORDINAL_POSITION, COMMENT FROM ${database}.INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`,
    [{ type: "TEXT", value: storedName(schema) }, { type: "TEXT", value: storedName(view) }]);
  return { view: storedName(view), columns: res.rows.map((r) => ({ name: String(r.COLUMN_NAME), type: String(r.DATA_TYPE ?? ""), position: Number(r.ORDINAL_POSITION), comment: r.COMMENT ?? null })) };
}

/** The schemas in the database this account can see (S&P keeps entities, financials and so on in separate ones). */
export async function discoverSchemas(sf: Snowflake, database: string) {
  if (!ident(database)) throw new SnowflakeError("sql", "SNOWFLAKE_DATABASE isn't a valid name.");
  const res = await sf.query(`SELECT SCHEMA_NAME, COMMENT FROM ${database}.INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME <> ? ORDER BY SCHEMA_NAME LIMIT 1000`, [{ type: "TEXT", value: "INFORMATION_SCHEMA" }]);
  return { schemas: res.rows.map((r) => ({ name: String(r.SCHEMA_NAME), comment: r.COMMENT ?? null })), truncated: res.truncated || res.rows.length >= 1000 };
}

export const NOT_MAPPED = "Snowflake is connected, but the statutory fields aren't mapped to S&P's views yet. A Corp Dev login can do this once on the Statutory view.";
/** pending: figures still "Not run" (the time ran out before they came back); asking again with the same question
    carries on from where it stopped, as each figure that came back is kept. */
export type StatAnswer = StatResult & { fetchedAt: string; fromStore: boolean; saved: boolean; pending: number };

/** The saved entry of one figure of a question: kind, sorted codes, years, the figure, that figure's whole mapping and
    the mapping's loaded entry when there is one. Two companies, years or kinds never share one. */
export async function figureStoreId(mapping: Mapping, q: StatQuery, f: StatFieldId): Promise<string> {
  return "statutory:f." + await shortHash(JSON.stringify(["figure", q.kind, [...q.codes].sort(), q.fromYear, q.toYear, f, mapping.fields[f] ?? null, ...(mapping.loaded !== undefined ? [{ loaded: mapping.loaded }] : [])]));
}
type SavedFigure = FigurePart & { fetchedAt: string };
/** A saved figure as it was put, or null for anything else (a figure later overwritten by a refresh that didn't reach it). */
function readFigure(doc: unknown, f: StatFieldId): SavedFigure | null {
  const d = doc as Partial<SavedFigure> | null;
  if (!d || typeof d !== "object" || !d.field || d.field.id !== f || !Array.isArray(d.field.rows) || d.field.error !== null || typeof d.fetchedAt !== "string") return null;
  return { field: d.field, names: d.names && typeof d.names === "object" ? d.names : {}, truncated: d.truncated === true, view: typeof d.view === "string" ? d.view : null, schemas: Array.isArray(d.schemas) ? d.schemas : [], fetchedAt: d.fetchedAt };
}
/** What replaces a saved entry that a refresh couldn't get to again, so the next call runs it afresh. */
const SUPERSEDED = { superseded: true };

/** A statutory query as the page and Claude both run it: the saved result when there is one (unless refresh),
    otherwise Snowflake. The mapping is part of the saved result's id, so a corrected mapping is used straight
    away. sf is null when Snowflake isn't set up.
    Each figure that comes back is also saved on its own (figureStoreId), and only figures not saved are run, so a
    question too big for one call is answered over several: each answer says how many figures are still pending. The
    whole answer is saved, as before, once nothing is pending. */
export async function savedOrFreshStatutory(sf: Snowflake | null, db: Db, database: string, schema: string, mapping: Mapping, q: StatQuery, fields: StatFieldId[],
  opts: { now: number; refresh?: boolean; deadline?: number; clock?: () => number }): Promise<StatAnswer> {
  const asked = [...fields].sort();
  // Each field's whole mapping (joins and where included) is hashed; the loaded entry too, when there is one, so
  // results saved before it existed keep their ids.
  const id = "statutory:" + await shortHash(JSON.stringify([q.kind, [...q.codes].sort(), q.fromYear, q.toYear, asked, asked.map((f) => mapping.fields[f] ?? null), ...(mapping.loaded !== undefined ? [{ loaded: mapping.loaded }] : [])]));
  const saved = opts.refresh ? null : await db.getStore(id);
  if (saved && (saved.doc as Record<string, unknown>).superseded !== true) {
    const doc = saved.doc as unknown as StatResult & { fetchedAt?: unknown };
    return { ...doc, fetchedAt: typeof doc.fetchedAt === "string" ? doc.fetchedAt : saved.fetched_at, fromStore: true, saved: true, pending: 0 };
  }
  if (!sf) throw new SnowflakeError("not_configured", SNOWFLAKE_NOT_CONFIGURED);
  if (!fieldStatus(mapping).some((f) => f.mapped)) throw new SnowflakeError("not_mapped", NOT_MAPPED);
  const now = new Date(opts.now).toISOString();
  // The figures saved earlier (unless refresh); only the rest are asked of Snowflake.
  const figIds = await Promise.all(fields.map((f) => figureStoreId(mapping, q, f)));
  const kept: (SavedFigure | null)[] = opts.refresh ? fields.map(() => null)
    : await Promise.all(fields.map(async (f, i) => (mapProblem(f, mapping.fields[f]) ? null : readFigure((await db.getStore(figIds[i]))?.doc ?? null, f))));
  const toRun = fields.filter((_, i) => !kept[i]);
  const fresh = toRun.length ? await runFigures(sf, database, schema, mapping, q, toRun, opts.deadline !== undefined ? { deadline: opts.deadline, now: opts.clock ?? Date.now } : undefined) : [];
  let k = 0;
  const parts: FigurePart[] = fields.map((_, i) => kept[i] ?? fresh[k++]);
  const label = `${q.kind} ${q.codes.join(",")} ${q.fromYear}-${q.toYear}`;
  // Each figure that came back without an error is kept, so the next call carries on from here.
  const pendingIds: string[] = [];
  await Promise.all(fields.map((f, i) => {
    if (kept[i]) return null;
    const p = parts[i];
    if (notRun(p.field)) { pendingIds.push(figIds[i]); return null; }
    if (!p.field.mapped || p.field.error !== null) return null;
    const doc: SavedFigure = { ...p, fetchedAt: now };
    return db.putStore({ id: figIds[i], kind: "statutory", label: `${label} ${f}`, doc: doc as unknown as Record<string, unknown> });
  }));
  const result = await assemble(sf, database, schema, mapping, q, parts);
  const pending = parts.filter((p) => notRun(p.field)).length;
  // A mixed answer is as old as its oldest figure.
  const fetchedAt = kept.reduce((a, s) => (s && s.fetchedAt < a ? s.fetchedAt : a), now);
  // From the store when every figure there is came from it: nothing was asked of Snowflake but the run dates.
  const fromStore = kept.some(Boolean) && fresh.every((p) => !p.field.mapped);
  let wasSaved = false;
  if (pending === 0) wasSaved = await db.putStore({ id, kind: "statutory", label, doc: { ...result, fetchedAt } as unknown as Record<string, unknown> });
  else if (opts.refresh) {
    // A refresh that didn't get to every figure: the older whole answer and the older copies of the figures it
    // didn't reach are set aside, so carrying on runs them afresh instead of mixing in the old ones.
    await Promise.all([id, ...pendingIds].map((x) => db.putStore({ id: x, kind: "statutory", label, doc: SUPERSEDED })));
  }
  return { ...result, fetchedAt, fromStore, saved: wasSaved, pending };
}

export async function getMapping(db: Db): Promise<Mapping> { return readMapping(await db.getSetting(MAPPING_ID)); }
export const isViewName = ident;
