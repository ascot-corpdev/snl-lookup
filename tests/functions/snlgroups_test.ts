// SNL groups and sub-groups (lookup kind "snl"): what a mapping with entity.snl and entity.snlName may say (and every
// reason one is refused), the exact SQL and bindings a lookup by SNL group key becomes, that company and group lookups
// are exactly as before, hostile keys and names, both shapes S&P's data may take (figures for the grouping itself, or a
// membership view joined with when: "snl"), the status and query actions, the "snl-find" name search (bound, capped,
// saved, refused when not mapped), Claude's query_statutory tool and the profile.
// Every schema, view, column, key, company, group and figure here is made up.
(globalThis as any).__SNL_TEST__ = true;
const statutory = await import(new URL("../../supabase/functions/snl-statutory/index.ts", import.meta.url).href);
const profile = await import(new URL("../../supabase/functions/snl-profile/index.ts", import.meta.url).href);
const chat = await import(new URL("../../supabase/functions/snl-chat/index.ts", import.meta.url).href);
import { Snowflake, snowflakeCreds } from "../../supabase/functions/_shared/snowflake.ts";
import { buildSnlFindSql, buildSql, codeOk, entityWords, type FieldMap, mapProblem, type Mapping, parseStatQuery, runStatutory, SNL_FIND_MAX, SNL_FIND_NOT_MAPPED, SNL_KEYS_BAD, SNL_NOT_MAPPED, snlFindQuery, snlGroupsFromList, snlStatus, type StatQuery } from "../../supabase/functions/_shared/statutory.ts";
import { TOOLS } from "../../supabase/functions/_shared/chat.ts";
import { DRAFT_SYSTEM, NO_SP_ID } from "../../supabase/functions/_shared/profile.ts";
import { checks, corpdev, env, fakeAnthropic, fakeClock, memoryDb, nobody, reader, req, say, toolResults, toolUse } from "./helpers/fakes.ts";
import { fakeSnowflake, type SfReply } from "./helpers/snowflake.ts";
import { joinReader, type SchemaTables } from "./helpers/statjoins.ts";

const { ok, done } = checks();
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const PAT = { SNOWFLAKE_ACCOUNT: "ab12345", SNOWFLAKE_USER: "svc_snl", SNOWFLAKE_WAREHOUSE: "WH_TEST", SNOWFLAKE_PAT: "test-pat-not-a-secret" };
const DB = "MI_XPRESSCLOUD", SCH = "XPRESSFEED";
const T = (v: string) => ({ type: "TEXT", value: v }), N = (v: number) => ({ type: "FIXED", value: String(v) });

// ---------- made-up views: companies, their figures, and SNL groups ----------
const TABLES: SchemaTables = {
  "ENTITY.ENTITY_LIST": [
    { ENTITY_ID: 1, NAIC_CD: "12345", ENTITY_NAME: "Calloway Insurance Co", GROUP_CD: "9100" },
    { ENTITY_ID: 2, NAIC_CD: "12346", ENTITY_NAME: "Calloway Home Co", GROUP_CD: "9100" },
  ],
  // (a) SNL groups with their own entity ids, whose periods carry S&P's consolidated figures for the grouping
  "ENTITY.SNL_GROUPS": [
    { ENTITY_ID: 7001, SNL_KEY: "GP4012345", SNL_NAME: "Calloway P&C Group", SNL_LEVEL: "Group" },
    { ENTITY_ID: 7002, SNL_KEY: "GP4012399", SNL_NAME: "Calloway Personal Lines Sub-group", SNL_LEVEL: "Sub-group" },
    { ENTITY_ID: 7003, SNL_KEY: "GP4019999", SNL_NAME: "Calloway Retired Grouping", SNL_LEVEL: "Retired" },
  ],
  // (b) only a membership view: each company's SNL sub-group key and name
  "ENTITY.SNL_MEMBERS": [
    { ENTITY_ID: 1, SUBGRP_KEY: "GP4012399", SUBGRP_NAME: "Calloway Personal Lines Sub-group" },
    { ENTITY_ID: 2, SUBGRP_KEY: "GP4012399", SUBGRP_NAME: "Calloway Personal Lines Sub-group" },
  ],
  "CORE_FIN.STOCK_PERIOD": [
    { PERIOD_ID: 101, ENTITY_ID: 1, PERIOD_END: "2024-12-31", SEQ: 1 },
    { PERIOD_ID: 102, ENTITY_ID: 2, PERIOD_END: "2024-12-31", SEQ: 1 },
    { PERIOD_ID: 201, ENTITY_ID: 7001, PERIOD_END: "2024-12-31", SEQ: 1 },
    { PERIOD_ID: 202, ENTITY_ID: 7001, PERIOD_END: "2024-12-31", SEQ: 2 },   // restated: the latest wins
    { PERIOD_ID: 203, ENTITY_ID: 7002, PERIOD_END: "2024-12-31", SEQ: 1 },
    { PERIOD_ID: 204, ENTITY_ID: 7001, PERIOD_END: "2024-06-30", SEQ: 1 },   // half year: not a year end
    { PERIOD_ID: 205, ENTITY_ID: 7003, PERIOD_END: "2024-12-31", SEQ: 1 },
  ],
  "CORE_FIN.FIN_STOCK_A": [
    { PERIOD_ID: 101, PHS_000: 5600 }, { PERIOD_ID: 102, PHS_000: 800 },
    // pooling between the two companies taken out: the group's own surplus is NOT 5600 + 800
    { PERIOD_ID: 201, PHS_000: 6000 }, { PERIOD_ID: 202, PHS_000: 6100 }, { PERIOD_ID: 203, PHS_000: 2500 }, { PERIOD_ID: 204, PHS_000: 1 }, { PERIOD_ID: 205, PHS_000: 77 },
  ],
};

const SP = { view: "CORE_FIN.STOCK_PERIOD", as: "SP", on: [{ left: "S.PERIOD_ID", right: "SP.PERIOD_ID" }] };
const E = { view: "ENTITY.ENTITY_LIST", as: "E", on: [{ left: "SP.ENTITY_ID", right: "E.ENTITY_ID" }], when: "company" as const };
const SG = { view: "ENTITY.SNL_GROUPS", as: "SG", on: [{ left: "SP.ENTITY_ID", right: "SG.ENTITY_ID" }], when: "snl" as const };
const SURPLUS: FieldMap = {
  view: "CORE_FIN.FIN_STOCK_A", as: "S", joins: [SP, E, SG],
  entity: { company: "E.NAIC_CD", name: "E.ENTITY_NAME", snl: "SG.SNL_KEY", snlName: "SG.SNL_NAME" },
  year: "SP.PERIOD_END", yearIsDate: true, value: "S.PHS_000",
  where: [{ column: "SP.PERIOD_END", month: 12 }, { column: "SG.SNL_LEVEL", in: ["Group", "Sub-group"], when: "snl" }],
  latest: "SP.SEQ", scale: 1000,
};
// (b): the company view for every lookup, and the membership view joined for SNL group lookups only
const MEMBERS: FieldMap = {
  view: "CORE_FIN.FIN_STOCK_A", as: "S", joins: [SP, { ...E, when: undefined }, { view: "ENTITY.SNL_MEMBERS", as: "M", on: [{ left: "E.ENTITY_ID", right: "M.ENTITY_ID" }], when: "snl" }],
  entity: { company: "E.NAIC_CD", name: "E.ENTITY_NAME", snl: "M.SUBGRP_KEY", snlName: "M.SUBGRP_NAME" },
  year: "SP.PERIOD_END", yearIsDate: true, value: "S.PHS_000", where: [{ column: "SP.PERIOD_END", month: 12 }], latest: "SP.SEQ", scale: 1000,
};
const MAPPING: Mapping = { fields: { surplus: SURPLUS } };
const Q: StatQuery = { kind: "snl", codes: ["GP4012345"], fromYear: 2024, toYear: 2024 };

// ---------- what a mapping may say ----------
{
  ok("a mapping with entity.snl, entity.snlName and when: \"snl\" joins and conditions is accepted", mapProblem("surplus", SURPLUS) === null, mapProblem("surplus", SURPLUS));
  ok("so is one that reaches SNL sub-groups through a membership view joined with when: \"snl\"", mapProblem("surplus", MEMBERS) === null, mapProblem("surplus", MEMBERS));
  ok("a figure mapped by SNL group key alone (no company or group column) is accepted", mapProblem("surplus", { ...SURPLUS, joins: [SP, SG], entity: { snl: "SG.SNL_KEY", snlName: "SG.SNL_NAME" } }) === null);
  ok("latest may name a column for SNL group lookups only", mapProblem("surplus", { ...SURPLUS, latest: ["SP.SEQ", { column: "SG.SNL_LEVEL", when: "snl" }] }) === null);
  const refused: [string, unknown, string][] = [
    ["entity.snl on a company-only alias", { ...SURPLUS, entity: { ...SURPLUS.entity, snl: "E.NAIC_CD" } }, "entity.snl names alias E, which is only joined for company lookups"],
    ["entity.snlName on a company-only alias", { ...SURPLUS, entity: { ...SURPLUS.entity, snlName: "E.ENTITY_NAME" } }, "entity.snlName names alias E, which is only joined for company lookups"],
    ["entity.company on an SNL-only alias", { ...SURPLUS, entity: { ...SURPLUS.entity, company: "SG.SNL_KEY" } }, "entity.company names alias SG, which is only joined for snl lookups"],
    ["entity.name on a company-only alias with no snlName", { ...SURPLUS, entity: { company: "E.NAIC_CD", name: "E.ENTITY_NAME", snl: "SG.SNL_KEY" } }, "entity.name names alias E, which is only joined for company lookups"],
    ["the value on an SNL-only alias", { ...SURPLUS, value: "SG.SNL_KEY" }, "value names alias SG, which is only joined for snl lookups"],
    ["a where entry for every lookup on an SNL-only alias", { ...SURPLUS, where: [{ column: "SG.SNL_LEVEL", equals: "Group" }] }, "where[0].column names alias SG, which is only joined for snl lookups"],
    ["a join for every lookup linked to an SNL-only alias", { ...SURPLUS, joins: [SP, E, SG, { view: "ENTITY.ENTITY_LIST", as: "X", on: [{ left: "SG.ENTITY_ID", right: "X.ENTITY_ID" }] }] }, "joins[3].on[0].left names alias SG, which is only joined for snl lookups"],
    ["a when that isn't a kind", { ...SURPLUS, joins: [SP, E, { ...SG, when: "SNL" }] }, 'joins[2].when must be "company", "group" or "snl"'],
    ["a where when that isn't a kind", { ...SURPLUS, where: [{ column: "SP.PERIOD_END", month: 12, when: "subgroup" }] }, 'where[0].when must be "company", "group" or "snl"'],
    ["entity.snl that isn't a column", { ...SURPLUS, entity: { ...SURPLUS.entity, snl: "SG.KEY; DROP TABLE X" } }, "entity.snl must be a column name"],
    ["entity.snlName that isn't a column", { ...SURPLUS, entity: { ...SURPLUS.entity, snlName: "SG.\"NAME\" OR 1=1" } }, "entity.snlName must be a column name"],
    ["entity.snl without an alias when there are joins", { ...SURPLUS, entity: { ...SURPLUS.entity, snl: "SNL_KEY" } }, "entity.snl must be ALIAS.COLUMN when there are joins"],
    ["entity with no company, group or snl column", { ...SURPLUS, entity: { name: "E.ENTITY_NAME", snlName: "SG.SNL_NAME" } }, "entity needs a company, group or snl column"],
  ];
  for (const [name, m, says] of refused) {
    const got = mapProblem("surplus", m);
    ok(`refused: ${name}, saying "${says}"`, got === says && buildSql(DB, SCH, m as FieldMap, Q) === null, got);
  }
}

// ---------- the SQL: a lookup by SNL group key, and company and group lookups exactly as before ----------
{
  const s = buildSql(DB, SCH, SURPLUS, { ...Q, codes: ["GP4012345", "GP4012399"] })!;
  ok("an SNL group lookup reads the SNL key column, joins only the views for every lookup and those marked snl, and keeps its own conditions",
    s.statement === `SELECT "SG".SNL_KEY AS CODE, "SG".SNL_NAME AS NAME, YEAR("SP".PERIOD_END) AS YR, NULL AS LINE, NULL AS STATE, "S".PHS_000 AS VAL FROM MI_XPRESSCLOUD.CORE_FIN.FIN_STOCK_A AS "S" JOIN MI_XPRESSCLOUD.CORE_FIN.STOCK_PERIOD AS "SP" ON "S".PERIOD_ID = "SP".PERIOD_ID JOIN MI_XPRESSCLOUD.ENTITY.SNL_GROUPS AS "SG" ON "SP".ENTITY_ID = "SG".ENTITY_ID WHERE "SG".SNL_KEY IN (?, ?) AND YEAR("SP".PERIOD_END) BETWEEN ? AND ? AND MONTH("SP".PERIOD_END) = ? AND "SG".SNL_LEVEL IN (?, ?) QUALIFY ROW_NUMBER() OVER (PARTITION BY "SG".SNL_KEY, "SG".SNL_NAME, YEAR("SP".PERIOD_END) ORDER BY "SP".SEQ DESC) = 1 ORDER BY 1, 3 LIMIT 20000`
    && same(s.bindings, [T("GP4012345"), T("GP4012399"), N(2024), N(2024), N(12), T("Group"), T("Sub-group")]), s);
  const c = buildSql(DB, SCH, SURPLUS, { ...Q, kind: "company", codes: ["12345"] })!;
  ok("a company lookup on the same mapping never touches the SNL views or conditions", !c.statement.includes("SNL_") && c.statement.includes('JOIN MI_XPRESSCLOUD.ENTITY.ENTITY_LIST AS "E"') && same(c.bindings, [T("12345"), N(2024), N(2024), N(12)]), c);
  const m = buildSql(DB, SCH, MEMBERS, { ...Q, codes: ["GP4012399"] })!;
  ok("through a membership view, each member company's rows stay apart (as for a NAIC group)", m.statement.includes('JOIN MI_XPRESSCLOUD.ENTITY.SNL_MEMBERS AS "M" ON "E".ENTITY_ID = "M".ENTITY_ID') && m.statement.includes('PARTITION BY "M".SUBGRP_KEY, "E".NAIC_CD, '), m.statement);
  // the same mapping without anything SNL gives exactly the statements it gave before
  const E_ALL = { ...E, when: undefined };
  const before: FieldMap = { ...SURPLUS, joins: [SP, E_ALL], entity: { company: "E.NAIC_CD", name: "E.ENTITY_NAME" }, where: [{ column: "SP.PERIOD_END", month: 12 }] };
  const withGroup: FieldMap = { ...before, entity: { ...before.entity, group: "E.GROUP_CD" } };
  const withBoth: FieldMap = { ...withGroup, joins: [SP, E_ALL, SG], entity: { ...withGroup.entity, snl: "SG.SNL_KEY", snlName: "SG.SNL_NAME" }, where: [...withGroup.where!, { column: "SG.SNL_LEVEL", equals: "Group", when: "snl" }], latest: ["SP.SEQ", { column: "SG.SNL_LEVEL", when: "snl" }] };
  for (const kind of ["company", "group"] as const) {
    const q = { ...Q, kind, codes: [kind === "company" ? "12345" : "9100"] };
    ok(`a ${kind} lookup is exactly as before when the mapping adds entity.snl and snl-only joins and conditions`, same(buildSql(DB, SCH, withGroup, q), buildSql(DB, SCH, withBoth, q)) && buildSql(DB, SCH, withBoth, q) !== null);
  }
  ok("a mapping without entity.snl can't be looked up by SNL group key", buildSql(DB, SCH, before, Q) === null);
  ok("a hostile key is only ever a bound value", (() => { const h = buildSql(DB, SCH, SURPLUS, { ...Q, codes: ["1' OR 1=1 --"] })!; return !h.statement.includes("OR 1=1") && h.bindings[0].value === "1' OR 1=1 --"; })());
}

// ---------- what a query may ask for ----------
{
  const p = (b: Record<string, unknown>) => parseStatQuery(b, 2026);
  const good = p({ kind: "snl", codes: ["gp4012345", " GP4012399 ", "GP4012345"], fromYear: 2020, toYear: 2024 });
  ok("a query by SNL group keys is read, keys trimmed, in upper case and once each", good.ok && good.q.kind === "snl" && same(good.q.codes, ["GP4012345", "GP4012399"]), good);
  ok("an SNL key is up to 3 letters and up to 12 digits", p({ kind: "snl", codes: ["GP123456789012"] }).ok && p({ kind: "snl", codes: ["c1"] }).ok && !p({ kind: "snl", codes: ["GP1234567890123"] }).ok && !p({ kind: "snl", codes: ["ABCD1"] }).ok);
  for (const [name, codes] of [["SQL", ["GP4012345 OR 1=1"]], ["a quote", ["GP40'12"]], ["no letters", ["4012345"]], ["no digits", ["GP"]], ["a decimal", ["GP4012.5"]], ["nothing", []], ["nine keys", ["GP1", "GP2", "GP3", "GP4", "GP5", "GP6", "GP7", "GP8", "GP9"]]] as [string, unknown[]][]) {
    const r = p({ kind: "snl", codes });
    ok(`SNL keys with ${name} are refused in plain words`, !r.ok && r.message === SNL_KEYS_BAD, r);
  }
  ok("company and group codes still take up to 6 digits, with the same words as before", !p({ kind: "company", codes: ["GP4012345"] }).ok && (p({ kind: "group", codes: ["GP4012345"] }) as any).message === "Give 1 to 8 NAIC codes (numbers of up to 6 digits).");
  ok("a kind written another way is refused", !p({ kind: "SNL", codes: ["1"] }).ok && /kind must be "company", "group" or "snl"/.test((p({ kind: "subgroup", codes: ["1"] }) as any).message));
  ok("codeOk and entityWords say each kind's own words", codeOk("snl", "GP4012345") && !codeOk("group", "GP4012345") && entityWords("snl", "GP4012345") === "SNL group GP4012345" && entityWords("group", "9100") === "NAIC group 9100");
}

// ---------- figures through the joined views, in both shapes ----------
{
  const clock = fakeClock(), sf = fakeSnowflake(clock, { on: joinReader({ tables: TABLES }) });
  const api = new Snowflake(snowflakeCreds(env(PAT)), { fetch: sf.fetch, now: clock.fn, sleep: clock.sleep });
  const r = await runStatutory(api, DB, SCH, MAPPING, { ...Q, codes: ["GP4012345", "GP4012399"] }, ["surplus"]);
  const rows = r.fields[0].rows.map((x) => [x.code, x.year, x.value]);
  ok("(a) an SNL group and a sub-group each come back with S&P's own consolidated figure (the restated one), not a sum of companies", same(rows, [["GP4012345", 2024, 6_100_000], ["GP4012399", 2024, 2_500_000]]) && r.kind === "snl", rows);
  ok("their names come from the SNL group's name column", same(r.entities, [{ code: "GP4012345", name: "Calloway P&C Group" }, { code: "GP4012399", name: "Calloway Personal Lines Sub-group" }]), r.entities);
  const co = await runStatutory(api, DB, SCH, MAPPING, { kind: "company", codes: ["12345", "12346"], fromYear: 2024, toYear: 2024 }, ["surplus"]);
  ok("the companies on the same mapping are read as before, and the group's figure isn't their sum", same(co.fields[0].rows.map((x) => x.value), [5_600_000, 800_000]) && 5_600_000 + 800_000 !== 6_100_000);
  const off = await runStatutory(api, DB, SCH, MAPPING, { ...Q, codes: ["GP4019999"] }, ["surplus"]);
  ok("an SNL grouping the mapping's snl conditions leave out gives nothing", off.fields[0].rows.length === 0 && off.fields[0].error === null);
  const mem = await runStatutory(api, DB, SCH, { fields: { surplus: MEMBERS } }, { ...Q, codes: ["GP4012399"] }, ["surplus"]);
  ok("(b) through a membership view only, the sub-group's member companies come back, one row each, under its key and name",
    same(mem.fields[0].rows.map((x) => [x.code, x.value]).sort(), [["GP4012399", 5_600_000], ["GP4012399", 800_000]].sort()) && mem.entities[0].name === "Calloway Personal Lines Sub-group", mem.fields[0].rows);
  const none = await runStatutory(api, DB, SCH, { fields: { surplus: { ...SURPLUS, joins: [SP, E], entity: { company: "E.NAIC_CD" }, where: [] } } }, Q, ["surplus"]);
  ok("a figure with no SNL group column says so in plain words", none.fields[0].mapped === false && none.fields[0].error === "This field has no SNL group column mapped (entity.snl), so it can't be looked up by SNL group key.", none.fields[0]);
}

// ---------- finding SNL groups by name: the statement ----------
{
  const s = buildSnlFindSql(DB, SCH, SURPLUS, "Calloway", 2026)!;
  ok("the name search reads the figure's own view, its joins for SNL lookups and its SNL conditions, one row a key, capped",
    s.statement === `SELECT "SG".SNL_KEY AS CODE, MAX("SG".SNL_NAME) AS NAME, MAX(YEAR("SP".PERIOD_END)) AS YR FROM MI_XPRESSCLOUD.CORE_FIN.FIN_STOCK_A AS "S" JOIN MI_XPRESSCLOUD.CORE_FIN.STOCK_PERIOD AS "SP" ON "S".PERIOD_ID = "SP".PERIOD_ID JOIN MI_XPRESSCLOUD.ENTITY.SNL_GROUPS AS "SG" ON "SP".ENTITY_ID = "SG".ENTITY_ID WHERE "SG".SNL_KEY IS NOT NULL AND ("SG".SNL_NAME ILIKE ? ESCAPE '!') AND YEAR("SP".PERIOD_END) BETWEEN ? AND ? AND MONTH("SP".PERIOD_END) = ? AND "SG".SNL_LEVEL IN (?, ?) GROUP BY "SG".SNL_KEY ORDER BY 2, 1 LIMIT ${SNL_FIND_MAX + 1}`
    && same(s.bindings, [T("%Calloway%"), N(2011), N(2026), N(12), T("Group"), T("Sub-group")]), s);
  ok("through a membership view it searches that view's name column", buildSnlFindSql(DB, SCH, MEMBERS, "Personal", 2026)!.statement.startsWith(`SELECT "M".SUBGRP_KEY AS CODE, MAX("M".SUBGRP_NAME) AS NAME`));
  const k = buildSnlFindSql(DB, SCH, SURPLUS, "GP4012399", 2026)!;
  ok("an SNL key also matches the key itself, bound, in upper case", k.statement.includes(`("SG".SNL_NAME ILIKE ? ESCAPE '!' OR "SG".SNL_KEY = ?)`) && same(k.bindings.slice(0, 2), [T("%GP4012399%"), T("GP4012399")]) && same(buildSnlFindSql(DB, SCH, SURPLUS, "gp4012399", 2026)!.bindings[1], T("GP4012399")));
  const h = buildSnlFindSql(DB, SCH, SURPLUS, "x' OR 1=1; DROP --", 2026)!;
  ok("a name that carries SQL is only ever a bound value", !/DROP|1=1|--/.test(h.statement) && h.bindings[0].value === "%x' OR 1=1; DROP --%");
  ok("%, _ and ! in a name are matched as themselves", buildSnlFindSql(DB, SCH, SURPLUS, "100%_a!", 2026)!.bindings[0].value === "%100!%!_a!!%");
  ok("a mapping without the name column, or a bad database name, makes no statement", buildSnlFindSql(DB, SCH, { ...SURPLUS, entity: { ...SURPLUS.entity, snlName: undefined } }, "Calloway", 2026) === null && buildSnlFindSql("MI; DROP", SCH, SURPLUS, "Calloway", 2026) === null);
  ok("what may be searched: 2 to 60 characters on one line", snlFindQuery("ab") === "ab" && snlFindQuery("a") === null && snlFindQuery("x".repeat(61)) === null && snlFindQuery("  Calloway\n\tP&C  ") === "Calloway P&C" && snlFindQuery(["Calloway"]) === null && snlFindQuery({ q: "x" }) === null);
  ok("snlStatus says whether SNL groups can be looked up, and found by name", same(snlStatus(MAPPING), { mapped: true, find: true, fields: 1 })
    && same(snlStatus({ fields: { surplus: { ...SURPLUS, entity: { ...SURPLUS.entity, snlName: undefined, name: undefined } } } }), { mapped: true, find: false, fields: 1 })
    && same(snlStatus({ fields: { surplus: { ...SURPLUS, joins: [SP, E], entity: { company: "E.NAIC_CD" }, where: [] } } }), { mapped: false, find: false, fields: 0 })
    && same(snlStatus({ fields: { surplus: { ...SURPLUS, value: "SG.SNL_KEY" } } }), { mapped: false, find: false, fields: 0 }));
}

// ---------- the actions, over a flat made-up view of SNL groups ----------
// The name search's statement is read here using the BOUND values: ILIKE with ! as the escape, the key, the years
// and the conditions; the figure statements go to the joined-view reader.
const FLAT_ROWS = [
  { SNL_KEY: "GP4012345", SNL_NAME: "Calloway P&C Group", SNL_LEVEL: "Group", STMT_YEAR: 2023, PHS: 5900 },
  { SNL_KEY: "GP4012345", SNL_NAME: "Calloway P&C Group", SNL_LEVEL: "Group", STMT_YEAR: 2024, PHS: 6100 },
  { SNL_KEY: "GP4012399", SNL_NAME: "Calloway Personal Lines Sub-group", SNL_LEVEL: "Sub-group", STMT_YEAR: 2023, PHS: 2500 },
  { SNL_KEY: "GP4020001", SNL_NAME: "Tarrow 100% Mutual_Group", SNL_LEVEL: "Group", STMT_YEAR: 2024, PHS: 300 },
  { SNL_KEY: "GP4020002", SNL_NAME: "Tarrow 1000 Mutual Group", SNL_LEVEL: "Group", STMT_YEAR: 2024, PHS: 200 },
  { SNL_KEY: "GP4030001", SNL_NAME: "Calloway Old Grouping", SNL_LEVEL: "Group", STMT_YEAR: 2001, PHS: 1 },   // too old to find
  { SNL_KEY: "GP4040001", SNL_NAME: "Calloway Retired", SNL_LEVEL: "Retired", STMT_YEAR: 2024, PHS: 1 },    // left out by the conditions
  ...Array.from({ length: 30 }, (_, i) => ({ SNL_KEY: `GP${5000000 + i}`, SNL_NAME: `Nonesuch Sub-group ${String(i + 1).padStart(2, "0")}`, SNL_LEVEL: "Sub-group", STMT_YEAR: 2024, PHS: 10 + i })),
];
const FLAT: FieldMap = { view: "SNL_FIN", entity: { snl: "SNL_KEY", snlName: "SNL_NAME" }, year: "STMT_YEAR", value: "PHS", where: [{ column: "SNL_LEVEL", in: ["Group", "Sub-group"] }], scale: 1000 };
const PLAIN: FieldMap = { view: "V_SURPLUS", entity: { company: "NAIC_CD", group: "GRP_CD" }, year: "YR", value: "VAL" };
const esc = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function findReader(rows: typeof FLAT_ROWS) {
  return (statement: string, b: { type: string; value: string }[]): SfReply | undefined => {
    const m = statement.match(/^SELECT (\w+) AS CODE, MAX\((\w+)\) AS NAME, MAX\((\w+)\) AS YR FROM MI_XPRESSCLOUD\.XPRESSFEED\.SNL_FIN WHERE \1 IS NOT NULL AND \(\2 ILIKE \? ESCAPE '!'( OR \1 = \?)?\) AND \3 BETWEEN \? AND \? AND SNL_LEVEL IN \(\?, \?\) GROUP BY \1 ORDER BY 2, 1 LIMIT (\d+)$/);
    if (!m) return undefined;
    const vals = b.map((x) => x.value);
    const pat = vals.shift()!, key = m[4] ? vals.shift()! : null, lo = Number(vals.shift()), hi = Number(vals.shift()), levels = vals;
    let re = "";
    for (let i = 0; i < pat.length; i++) { const ch = pat[i]; re += ch === "!" ? esc(pat[++i]) : ch === "%" ? ".*" : ch === "_" ? "." : esc(ch); }
    const like = new RegExp(`^${re}$`, "is");
    const hit = rows.filter((r) => (like.test(r.SNL_NAME) || (key !== null && String(r.SNL_KEY) === key)) && r.STMT_YEAR >= lo && r.STMT_YEAR <= hi && levels.includes(r.SNL_LEVEL));
    const by = new Map<string, { name: string; yr: number }>();
    for (const r of hit) { const g = by.get(r.SNL_KEY); by.set(r.SNL_KEY, { name: !g || r.SNL_NAME > g.name ? r.SNL_NAME : g.name, yr: Math.max(g?.yr ?? 0, r.STMT_YEAR) }); }
    const out = [...by.entries()].sort((a, z) => (a[1].name < z[1].name ? -1 : a[1].name > z[1].name ? 1 : a[0].localeCompare(z[0]))).slice(0, Number(m[5]));
    return { columns: ["CODE", "NAME", "YR"], rows: out.map(([k, v]) => [k, v.name, v.yr]) };
  };
}
function fnWorld(mapping: unknown = { fields: { surplus: FLAT } }) {
  const clock = fakeClock(), db = memoryDb(clock), rows = joinReader({ tables: { "XPRESSFEED.SNL_FIN": FLAT_ROWS as any } }), find = findReader(FLAT_ROWS);
  const sf = fakeSnowflake(clock, { on: (s, b) => find(s, b) ?? rows(s, b) });
  if (mapping !== null) db.settings.set("statutory_mapping", mapping as Record<string, unknown>);
  const deps = { env: env(PAT), fetch: sf.fetch, now: clock.fn, whoIs: corpdev, db, sleep: clock.sleep };
  const call = async (body: unknown, over: Record<string, unknown> = {}) => { const res: Response = await statutory.handle(req("snl-statutory", body), { ...deps, ...over }); return { status: res.status, body: await res.json() }; };
  return { clock, db, sf, call };
}
// ---------- finding SNL groups in the company list (loaded with its SNL group columns): no Snowflake cost ----------
const LISTED = [
  { companyId: "4000001", companyName: "Calloway Insurance Co", naicCompanyCode: "90001", institutionId: "5000001", spStatEntityId: "C90001", naicGroupCode: null, naicGroupName: "Calloway Mutual (SNL P&C Group)",
    snlGroupName: "Calloway Mutual (SNL P&C Group)", snlGroupKey: "GP4012345", snlSubgroupName: "Calloway Personal (SNL P&C Subgroup)", snlSubgroupKey: "GP4012399" },
  { companyId: "4000002", companyName: "Calloway Home Co", naicCompanyCode: "90002", institutionId: "5000002", spStatEntityId: "C90002", naicGroupCode: null, naicGroupName: "Calloway Mutual (SNL P&C Group)",
    snlGroupName: "Calloway Mutual (SNL P&C Group)", snlGroupKey: "GP4012345", snlSubgroupName: "Calloway Personal (SNL P&C Subgroup)", snlSubgroupKey: "GP4012399" },
  { companyId: "4000003", companyName: "Calloway Coastal Co", naicCompanyCode: "90003", institutionId: "5000003", spStatEntityId: "C90003", naicGroupCode: null, naicGroupName: "Calloway Mutual (SNL P&C Group)",
    snlGroupName: "Calloway Mutual (SNL P&C Group)", snlGroupKey: "GP4012345" },
  { companyId: "4000107", companyName: "Tarrow Mutual Insurance Co", naicCompanyCode: "90107", institutionId: "5000107", spStatEntityId: "C90107", naicGroupCode: null, naicGroupName: "Tarrow (SNL P&C Group)",
    snlGroupName: "Tarrow (SNL P&C Group)", snlGroupKey: "GP4020001" },
];
function listed(w: { db: any }) { for (const e of LISTED) w.db.store.set(`entity:${e.companyId}`, { id: `entity:${e.companyId}`, kind: "entity", label: e.companyName, doc: structuredClone(e), fetched_at: "2026-11-01T00:00:00.000Z" }); }
{
  const pure = snlGroupsFromList(LISTED as any, "calloway");
  ok("from the company list: each SNL group and subgroup once, its level, and how many companies are in it", same(pure.matches, [
    { key: "GP4012345", name: "Calloway Mutual (SNL P&C Group)", level: "group", members: 3, latestYear: null },
    { key: "GP4012399", name: "Calloway Personal (SNL P&C Subgroup)", level: "subgroup", members: 2, latestYear: null }]) && pure.more === false, pure);
  ok("a key finds its group or subgroup, in any letter case", same(snlGroupsFromList(LISTED as any, "gp4012399").matches.map((m) => [m.key, m.level]), [["GP4012399", "subgroup"]]));
  ok("a company with a group and no subgroup counts in the group only", snlGroupsFromList(LISTED as any, "Tarrow").matches.length === 1 && snlGroupsFromList(LISTED as any, "Tarrow").matches[0].members === 1);
  const w = fnWorld();
  listed(w);
  const st = await w.call({ action: "status" });
  ok("status says the company list has SNL groups", st.body.snl.list === true, st.body.snl);
  const f = await w.call({ action: "snl-find", q: "Calloway" }, { whoIs: reader });
  ok("snl-find answers from the company list first, and asks Snowflake nothing", f.status === 200 && f.body.source === "list" && same(f.body.matches.map((m: any) => [m.key, m.level, m.members]), [["GP4012345", "group", 3], ["GP4012399", "subgroup", 2]]) && w.sf.statements.length === 0, f.body);
  const k = await w.call({ action: "snl-find", q: "gp4020001" });
  ok("a key in the company list is found there too", k.body.source === "list" && same(k.body.matches.map((m: any) => m.key), ["GP4020001"]) && w.sf.statements.length === 0, k.body);
  const sf = await w.call({ action: "snl-find", q: "Nonesuch" });
  ok("a name the company list doesn't have is asked of Snowflake when the name column is mapped", sf.body.source === "snowflake" && sf.body.matches.length === SNL_FIND_MAX && w.sf.statements.length === 1, sf.body.source);
  const only = fnWorld({ fields: { surplus: { ...FLAT, entity: { snl: "SNL_KEY" } } } });
  listed(only);
  const none = await only.call({ action: "snl-find", q: "Nonesuch" });
  const s2 = await only.call({ action: "status" });
  ok("with the company list but no name column mapped: a name it doesn't have finds nothing, plainly, and no Snowflake", none.status === 200 && none.body.source === "list" && none.body.matches.length === 0 && only.sf.statements.length === 0 && same(s2.body.snl, { mapped: true, find: false, list: true, fields: 1 }), none.body);
}
const statementsSent = (w: { sf: { statements: { statement: string }[] } }) => w.sf.statements.filter((s) => !/LOADTRACKER/.test(s.statement)).length;
{
  const w = fnWorld();
  const st = await w.call({ action: "status" });
  ok("status says SNL groups can be looked up and found by name", st.status === 200 && same(st.body.snl, { mapped: true, find: true, list: false, fields: 1 }), st.body.snl);
  const f = await w.call({ action: "snl-find", q: "calloway" }, { whoIs: reader });
  ok("any login finds SNL groups and sub-groups by part of the name, case ignored, with the latest year of figures",
    f.status === 200 && f.body.source === "snowflake" && same(f.body.matches, [{ key: "GP4012345", name: "Calloway P&C Group", level: "group", members: null, latestYear: 2024 }, { key: "GP4012399", name: "Calloway Personal Lines Sub-group", level: "subgroup", members: null, latestYear: 2023 }]) && f.body.more === false && f.body.fromStore === false, f.body);
  ok("one statement was sent, and it holds nothing the reader typed", statementsSent(w) === 1 && !w.sf.statements[0].statement.toLowerCase().includes("calloway"));
  const again = await w.call({ action: "snl-find", q: "Calloway" });
  ok("the same search again opens from the saved answer and asks Snowflake nothing", again.body.fromStore === true && same(again.body.matches, f.body.matches) && statementsSent(w) === 1, again.body);
  const fresh = await w.call({ action: "snl-find", q: "Calloway", refresh: true });
  ok("refresh asks again", fresh.body.fromStore === false && statementsSent(w) === 2);
  w.clock.now += 8 * 86_400_000;
  await w.call({ action: "snl-find", q: "Calloway" });
  ok("a saved search is asked again after a week", statementsSent(w) === 3);
  const pct = await w.call({ action: "snl-find", q: "100%" });
  ok("% in a name is matched as itself", same(pct.body.matches.map((m: any) => m.key), ["GP4020001"]), pct.body);
  const us = await w.call({ action: "snl-find", q: "l_Group" });
  ok("_ in a name is matched as itself", same(us.body.matches.map((m: any) => m.key), ["GP4020001"]), us.body);
  const key = await w.call({ action: "snl-find", q: "GP4012399" });
  ok("a key finds that SNL group", same(key.body.matches.map((m: any) => m.key), ["GP4012399"]), key.body);
  const many = await w.call({ action: "snl-find", q: "Nonesuch" });
  ok(`at most ${SNL_FIND_MAX} come back, and more says there are others`, many.body.matches.length === SNL_FIND_MAX && many.body.more === true && many.body.matches[0].name === "Nonesuch Sub-group 01", many.body.matches.length);
  const n = statementsSent(w);
  for (const q of ["a", "", " ", "x".repeat(61), ["Calloway"], { q: "Calloway" }, null, undefined]) {
    const r = await w.call({ action: "snl-find", q });
    ok(`a search for ${JSON.stringify(q)} is refused and nothing is sent`, r.status === 400 && r.body.message === "Type 2 to 60 characters of an SNL group's name, or its SNL key (such as GP1234567)." && statementsSent(w) === n, r.body);
  }
  ok("signed out: 401", (await w.call({ action: "snl-find", q: "Calloway" }, { whoIs: nobody })).status === 401);
  const q1 = await w.call({ action: "query", kind: "snl", codes: ["GP4012345"], fromYear: 2023, toYear: 2024, fields: ["surplus"] });
  ok("a query by SNL group key gives that group's figures and name", q1.status === 200 && q1.body.kind === "snl" && same(q1.body.fields[0].rows.map((r: any) => [r.year, r.value]), [[2023, 5_900_000], [2024, 6_100_000]]) && q1.body.entities[0].name === "Calloway P&C Group", q1.body);
  const bad = await w.call({ action: "query", kind: "snl", codes: ["GP4012345; DROP"], fields: ["surplus"] });
  ok("a query with a key that isn't an SNL key is refused", bad.status === 400 && /SNL group keys/.test(bad.body.message));
}
{
  const noName = fnWorld({ fields: { surplus: { ...FLAT, entity: { snl: "SNL_KEY" } } } });
  const s = await noName.call({ action: "status" });
  const r = await noName.call({ action: "snl-find", q: "Calloway" });
  ok("with the key column but no name column, SNL groups can be looked up but not found by name, and the search says why", same(s.body.snl, { mapped: true, find: false, list: false, fields: 1 }) && r.status === 409 && r.body.error === "not_mapped" && r.body.message === SNL_FIND_NOT_MAPPED && noName.sf.statements.length === 0, r.body);
  const plain = fnWorld({ fields: { surplus: PLAIN } });
  const ps = await plain.call({ action: "status" });
  const pq = await plain.call({ action: "query", kind: "snl", codes: ["GP4012345"], fields: ["surplus"] });
  ok("a mapping with no SNL group column: status says so, and a query by SNL key is refused plainly before Snowflake is asked", same(ps.body.snl, { mapped: false, find: false, list: false, fields: 0 }) && pq.status === 409 && pq.body.error === "not_mapped" && pq.body.message === SNL_NOT_MAPPED && plain.sf.statements.length === 0, pq.body);
  ok("no mapping saved at all: SNL groups aren't offered", same((await fnWorld(null).call({ action: "status" })).body.snl, { mapped: false, find: false, list: false, fields: 0 }));
  const offr = await fnWorld().call({ action: "snl-find", q: "Calloway" }, { env: env({}) });
  ok("Snowflake not set up: not set up yet", offr.status === 503 && offr.body.error === "not_configured", offr.body);
}

// ---------- Claude's query_statutory tool ----------
{
  const t = TOOLS.find((x) => x.name === "query_statutory") as any;
  ok("the tool stays strict and takes kind company, group or snl, nothing else", t.strict === true && same(t.input_schema.properties.kind.enum, ["company", "group", "snl"]) && t.input_schema.additionalProperties === false && same(t.input_schema.required, ["kind", "naic_codes", "from_year", "to_year", "fields"]));
  ok("its description says S&P's own SNL figures are a consolidation, not a sum of members", /not the sum of its members/.test(t.description) && /pooling/.test(t.description));
  async function ask(mapping: unknown, input: Record<string, unknown>) {
    const w = fnWorld(mapping);
    const seen: Record<string, any> = {};
    const claude = fakeAnthropic([
      { content: [toolUse("q1", "query_statutory", input)] },
      (body) => { seen.r1 = toolResults(body).q1; return { content: [say("Done.")] }; },
      { content: [say(JSON.stringify({ needs_table: false, title: "", columns: [], rows: [], notes: [] }))] },
    ]);
    const pending: Promise<unknown>[] = [];
    const deps = { env: env({ ...PAT, ANTHROPIC_API_KEY: "test-anthropic-key" }), fetch: w.sf.fetch, anthropicFetch: claude.fetch,
      now: w.clock.fn, whoIs: async () => ({ id: "login-7a1c", role: "reader" }), db: w.db, sleep: w.clock.sleep, background: (p: Promise<unknown>) => { pending.push(p); } };
    const res: Response = await chat.handle(req("snl-chat", { action: "ask", question: "What is the Calloway P&C Group's surplus?" }), deps);
    await res.json();
    while (pending.length) await pending.shift();
    return { r: seen.r1, sf: w.sf, claude };
  }
  const a = await ask(undefined, { kind: "snl", naic_codes: ["GP4012345"], from_year: 2024, to_year: 2024, fields: ["surplus"] });
  ok("Claude asks by SNL group key and gets that group's figure", a.r && !a.r.isError && a.r.value.kind === "snl" && a.r.value.fields[0].rows[0].value === 6_100_000, a.r);
  ok("Claude's instructions explain SNL groups", /SNL group key \(kind \\"snl\\"\)/.test(JSON.stringify(a.claude.calls[0].body.system)), a.claude.calls[0]?.body?.system);
  const b = await ask({ fields: { surplus: PLAIN } }, { kind: "snl", naic_codes: ["GP4012345"], from_year: 2024, to_year: 2024, fields: [] });
  ok("with no SNL group column mapped, Claude is told plainly and nothing is asked of Snowflake", b.r?.isError === true && JSON.stringify(b.r.value).includes("entity.snl") && b.sf.statements.length === 0, b.r);
  const c = await ask(undefined, { kind: "snl", naic_codes: ["GP4012345 OR 1=1"], from_year: 2024, to_year: 2024, fields: [] });
  ok("a key that isn't a whole number is refused before any statement", c.r?.isError === true && /SNL group keys/.test(JSON.stringify(c.r.value)) && c.sf.statements.length === 0, c.r);
}

// ---------- the profile ----------
{
  const w = fnWorld();
  const call = async (body: unknown, mapping?: unknown) => {
    if (mapping !== undefined) w.db.settings.set("statutory_mapping", mapping as Record<string, unknown>);
    const res: Response = await profile.handle(req("snl-profile", body), { env: env(PAT), fetch: w.sf.fetch, now: w.clock.fn, whoIs: reader, db: w.db, sleep: w.clock.sleep });
    return { status: res.status, body: await res.json() };
  };
  const st = await call({ action: "status" });
  ok("the profile's status carries the SNL status", same(st.body.statutory.snl, { mapped: true, find: true, list: false, fields: 1 }), st.body.statutory);
  const f = await call({ action: "facts", kind: "snl", code: "GP4012345", toYear: 2024 });
  ok("a profile of an SNL group: its name from S&P's figures, kind snl, and filings left out with the reason", f.status === 200 && f.body.facts.entity.kind === "snl" && f.body.facts.entity.code === "GP4012345" && f.body.facts.entity.name === "Calloway P&C Group" && f.body.facts.filings.unavailable === NO_SP_ID.snl, f.body.facts?.entity ?? f.body);
  ok("its surplus is the group's own figure", JSON.stringify(f.body.facts?.series ?? {}).includes("6100000"), f.body.facts?.series);
  const bad = await call({ action: "facts", kind: "snl", code: "4012345" });
  ok("a key without its letters is refused", bad.status === 400 && /SNL group key/.test(bad.body.message));
  const off = await call({ action: "facts", kind: "snl", code: "GP4012345" }, { fields: { surplus: PLAIN } });
  ok("with no SNL group column mapped, the profile says so", off.status === 409 && off.body.message === SNL_NOT_MAPPED, off.body);
  ok("the profile's instructions explain an SNL group's figures", DRAFT_SYSTEM.includes('"snl" is an SNL group or sub-group') && DRAFT_SYSTEM.includes("not the sum of its member companies"));
}

done();
