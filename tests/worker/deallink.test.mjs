// The deal tracker's address reaches the page through the Worker's config.js, from the optional DEAL_DESK_URL
// setting, as ORG_NAME does: a plain https address goes through, anything else is served blank, and no value can
// break out of the script. The page checks it again (tests/web/deallink.test.cjs). Every address here is made up.
import { configScript, dealDeskUrl, pageSettings } from "../../worker/index.js";

let pass = 0, fail = 0;
const ok = (name, cond, detail) => { if (cond) pass++; else { fail++; console.log("FAIL " + name, JSON.stringify(detail)); } };
const run = (src) => { const w = {}; new Function("window", src)(w); return w.SNL_CONFIG; };
const ENV = { SUPABASE_URL: "https://abcdefgh.supabase.co", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_made_up", ORG_NAME: "Calloway Group" };

const set = run(configScript({ ...ENV, DEAL_DESK_URL: "  https://tracker.example.test/deals  " }));
ok("a DEAL_DESK_URL that is set is served, trimmed, as dealDeskUrl beside the other settings", JSON.stringify(set) === JSON.stringify({ supabaseUrl: "https://abcdefgh.supabase.co", supabaseAnonKey: "sb_publishable_made_up", orgName: "Calloway Group", dealDeskUrl: "https://tracker.example.test/deals", signOn: "cloudflare" }), set);
ok("without it, dealDeskUrl is blank", run(configScript(ENV)).dealDeskUrl === "" && pageSettings({}).dealDeskUrl === "");

const bad = ["javascript:alert(1)", "http://tracker.example.test/", "https://user:pw@tracker.example.test/", "https://user@tracker.example.test/", "https://@tracker.example.test/",
  "https://tracker.example.test/a b", "https://tracker.example.test/a\nb", "https://tracker.example.test/" + "x".repeat(300), "//tracker.example.test/", "https:tracker.example.test",
  "https://", "https:\\\\tracker.example.test", "data:text/html,hi", "tracker.example.test", "", "   ", undefined];
const served = bad.map((v) => [v, run(configScript({ ...ENV, DEAL_DESK_URL: v })).dealDeskUrl]);
ok("anything but a plain https address is served blank: javascript:, http, credentials, spaces, over 300 characters, no https://", served.every(([, v]) => v === ""), served.filter(([, v]) => v !== ""));
ok("an address with a path, a query and a fragment is kept", dealDeskUrl("https://tracker.example.test/deals?view=open#top") === "https://tracker.example.test/deals?view=open#top");

const hostile = configScript({ ...ENV, DEAL_DESK_URL: 'https://tracker.example.test/</script><script>alert(1)</script>"x' });
ok("a hostile address can't end the script or start markup", !hostile.includes("<") && hostile.split("\n").filter(Boolean).length === 1 && typeof run(hostile).dealDeskUrl === "string", hostile);
ok("whatever is served is still a plain https address with no markup", /^https:\/\/tracker\.example\.test\/%3C\/script%3E/.test(run(hostile).dealDeskUrl) || run(hostile).dealDeskUrl === "", run(hostile).dealDeskUrl);

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
