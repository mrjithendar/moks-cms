/**
 * KAN-207 (D-412): write the agent SLO recording rules and alerts (docs/slo/prometheus-rules.yml) and the Grafana
 * dashboard (docs/slo/grafana/agent-slos.json) from docs/slo/agent-slos.yml. Then run `python3 scripts/build-alerts.py`
 * to refresh the miniKube handoff file. Nothing is applied to a cluster or a Grafana.
 *
 *   npm run slo:rules              # (re)write both files
 *   npm run slo:rules -- --check   # exit 1 when a committed file differs from the spec (CI runs the same in vitest)
 */
import fs from "node:fs";
import path from "node:path";
import { renderDashboard } from "../src/lib/slo/dashboard";
import { renderRulesFile } from "../src/lib/slo/rules";
import { SLO_DASHBOARD_FILE, SLO_RULES_FILE, loadSloSpec } from "../src/lib/slo/spec";

const spec = loadSloSpec();
const outputs: [string, string][] = [
  [SLO_RULES_FILE, renderRulesFile(spec)],
  [SLO_DASHBOARD_FILE, renderDashboard(spec)],
];
let stale = 0;
for (const [file, text] of outputs) {
  if (process.argv.includes("--check")) {
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== text) {
      console.error(`${file} is stale: run npm run slo:rules`);
      stale++;
    } else console.log(`${file} is up to date (spec ${spec.version})`);
  } else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    console.log(`wrote ${file} (spec ${spec.version})`);
  }
}
process.exit(stale ? 1 : 0);
