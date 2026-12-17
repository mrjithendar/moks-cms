/**
 * KAN-207 (D-412): candidate against baseline evaluation report. Runs the same cases (the labelled quality regression
 * dataset and the human-scored drafts) for the baseline and each candidate fixture in tests/fixtures/agent-evals/versions,
 * compares them with docs/slo/eval-thresholds.json and writes docs/slo/evaluation/comparison.md and results.json (sample
 * counts included). No model, no network, nothing spent: fixtures and the deterministic quality code only.
 *
 *   npm run slo:eval              # write the report
 *   npm run slo:eval -- --check   # exit 1 when the committed report differs (CI runs the same in vitest)
 */
import fs from "node:fs";
import { COMPARISON_REPORT, COMPARISON_RESULTS, evaluationReport } from "../src/lib/slo/report";

const { markdown, results } = evaluationReport();
const files: [string, string][] = [
  [COMPARISON_REPORT, markdown],
  [COMPARISON_RESULTS, results],
];
let stale = 0;
for (const [file, text] of files) {
  if (process.argv.includes("--check")) {
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== text) {
      console.error(`${file} is stale: run npm run slo:eval`);
      stale++;
    }
  } else {
    fs.writeFileSync(file, text);
    console.log(`wrote ${file}`);
  }
}
process.exit(stale ? 1 : 0);
