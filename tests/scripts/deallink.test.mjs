// The GitHub Pages copy: the deploy step that writes web/config.js also writes dealDeskUrl from the optional
// repository variable DEAL_DESK_URL, as it writes orgName from ORG_NAME. Run on this machine against made-up values;
// nothing touches GitHub. The page checks the address before it shows a link (tests/web/deallink.test.cjs).
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const ok = (name, cond, detail) => { if (cond) pass++; else { fail++; console.log("FAIL " + name, JSON.stringify(detail)); } };

/** The shell under the first "run: |" of a workflow file, with its indentation removed. */
function runBlock(file) {
  const lines = readFileSync(join(here, "../../.github/workflows", file), "utf8").split("\n");
  const at = lines.findIndex((l) => /^\s+run: \|\s*$/.test(l));
  const indent = lines[at].match(/^\s*/)[0].length + 2;
  const out = [];
  for (const l of lines.slice(at + 1)) { if (l.trim() && l.match(/^\s*/)[0].length < indent) break; out.push(l.slice(indent)); }
  return out.join("\n");
}
const sh = (script, env, cwd) => new Promise((resolve) => {
  const child = spawn("bash", ["-e", "-c", script], { cwd, env: { PATH: process.env.PATH, ...env } });
  let out = "";
  child.stdout.on("data", (d) => { out += d; }); child.stderr.on("data", (d) => { out += d; });
  child.on("close", (status) => resolve({ status, out }));
});

const yml = readFileSync(join(here, "../../.github/workflows/pages.yml"), "utf8");
ok("the deploy step reads the repository variable DEAL_DESK_URL", /DEAL_DESK_URL: \$\{\{ vars\.DEAL_DESK_URL \}\}/.test(yml));

const script = runBlock("pages.yml");
const dir = mkdtempSync(join(tmpdir(), "snl-deallink-"));
mkdirSync(join(dir, "web"));
const config = () => { const window = {}; new Function("window", readFileSync(join(dir, "web/config.js"), "utf8"))(window); return window.SNL_CONFIG; };
const SB = { SUPABASE_URL: "https://abcdefgh.supabase.co", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_madeup" };

const set = await sh(script, { ...SB, DEAL_DESK_URL: "  https://tracker.example.test/deals " }, dir);
ok("an address that is set is written, trimmed, as dealDeskUrl", set.status === 0 && config().dealDeskUrl === "https://tracker.example.test/deals", set.out);
const unset = await sh(script, SB, dir);
ok("without the variable, dealDeskUrl is written blank", unset.status === 0 && config().dealDeskUrl === "" && config().orgName === "");
const quoted = await sh(script, { ...SB, DEAL_DESK_URL: 'https://tracker.example.test/"};alert(1);//</script>' }, dir);
ok("an address with quotes stays one string value in the settings file", quoted.status === 0 && config().dealDeskUrl === 'https://tracker.example.test/"};alert(1);//</script>' && Object.keys(config()).length === 5, config());
rmSync(dir, { recursive: true, force: true });

// The committed settings file names no tracker: the address is a setting, never part of the public code.
const committed = readFileSync(join(here, "../../web/config.js"), "utf8");
ok("the committed config.js has a blank dealDeskUrl", /dealDeskUrl:\s*""/.test(committed));

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
