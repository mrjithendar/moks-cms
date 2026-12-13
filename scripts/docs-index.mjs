#!/usr/bin/env node
/**
 * Prints the decisions (docs/seo/decisions/) and the progress log (docs/progress/) in order, as markdown tables on
 * stdout. Nothing is written: a tracked list of entries would make parallel pull requests conflict again.
 *
 *   npm run docs:index                 # both
 *   npm run docs:index -- decisions    # number, date, title, file
 *   npm run docs:index -- progress     # date, title, file (newest first, like the old log)
 */
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const which = process.argv[2] ?? "all";

const headingOf = (file) => fs.readFileSync(file, "utf8").split("\n", 1)[0].replace(/^##\s+/, "");
const dateIn = (s) => /\b(\d{4}-\d{2}-\d{2})\b/.exec(s)?.[1] ?? "";
const cell = (s) => s.replace(/\|/g, "\\|");

if (which === "all" || which === "decisions") {
  const dir = path.join(root, "docs/seo/decisions");
  const rows = fs
    .readdirSync(dir)
    .filter((f) => /^D-\d+-.*\.md$/.test(f))
    .map((f) => {
      const heading = headingOf(path.join(dir, f));
      const m = /^D-(\d+)\s+(.*)$/.exec(heading);
      return { n: Number(f.slice(2, f.indexOf("-", 2))), id: m ? `D-${m[1]}` : "?", title: m ? m[2] : heading, f };
    })
    .sort((a, b) => a.n - b.n);
  console.log(`## Decisions (${rows.length})\n\n| Id | Date | Title | File |\n|---|---|---|---|`);
  for (const r of rows) console.log(`| ${r.id} | ${dateIn(r.title)} | ${cell(r.title)} | decisions/${r.f} |`);
  console.log();
}

if (which === "all" || which === "progress") {
  const dir = path.join(root, "docs/progress");
  const rows = fs
    .readdirSync(dir)
    .filter((f) => f !== "README.md" && f.endsWith(".md"))
    .sort()
    .reverse();
  console.log(`## Progress (${rows.length}, newest first)\n\n| Date | Title | File |\n|---|---|---|`);
  for (const f of rows) console.log(`| ${f.slice(0, 10)} | ${cell(headingOf(path.join(dir, f)))} | progress/${f} |`);
  console.log();
}

if (!["all", "decisions", "progress"].includes(which)) {
  console.error("usage: npm run docs:index [-- decisions|progress]");
  process.exit(2);
}
