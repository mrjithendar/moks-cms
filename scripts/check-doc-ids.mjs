#!/usr/bin/env node
/**
 * Numbering guard (CI: ci-repo.yml, hygiene). Parallel pull requests each take "the next number"; this catches two
 * that took the same one. Fails when:
 * - two files in docs/seo/decisions/ claim the same D number;
 * - a decision file's name (D-NNN-<slug>.md) and its first line (## D-NNN Title) disagree, or a file holds two
 *   decisions;
 * - a progress file in docs/progress/ is not named YYYY-MM-DD-NN-<slug>.md or does not start with a "## " heading;
 * - an entry was added to the old single files docs/seo/DECISIONS.md or docs/PROGRESS.md (now index files);
 * - two migrations in src/db/migrations/ share a number (0027 and 0102 are pairs already applied, kept as they are).
 * Plain Node, no dependencies: the hygiene job does not install packages.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
const errors = [];
const fail = (file, message) => {
  errors.push(`${file}: ${message}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error file=${file}::${message}`);
};
const list = (rel) => (fs.existsSync(path.join(root, rel)) ? fs.readdirSync(path.join(root, rel)).sort() : []);
const text = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
/** Level-2 headings outside code fences. */
const headings = (body) => {
  let fence = false;
  const out = [];
  for (const line of body.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    else if (!fence && /^## /.test(line)) out.push(line);
  }
  return out;
};

// Decisions
const DEC = "docs/seo/decisions";
const byNumber = new Map();
for (const f of list(DEC)) {
  if (f === "README.md") continue;
  const rel = `${DEC}/${f}`;
  const m = /^D-(\d{3,})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.exec(f);
  if (!m) {
    fail(rel, "name must be D-NNN-<slug>.md (three-digit number, lowercase words joined by -)");
    continue;
  }
  const n = Number(m[1]);
  byNumber.set(n, [...(byNumber.get(n) ?? []), rel]);
  const body = text(rel);
  const first = body.split("\n", 1)[0];
  const h = /^## D-(\d+)\s+\S/.exec(first);
  if (!h) fail(rel, `first line must be "## D-${n} Title", found "${first}"`);
  else if (Number(h[1]) !== n) fail(rel, `file name says D-${n} but the heading says D-${h[1]}`);
  const more = headings(body).filter((l) => /^## D-\d+/.test(l));
  if (more.length > 1) fail(rel, `holds ${more.length} decisions (${more.map((l) => l.split(" ")[1]).join(", ")}); one per file`);
}
for (const [n, files] of byNumber) {
  if (files.length > 1) fail(files[1], `D-${n} is claimed by ${files.length} files: ${files.join(", ")}; take the next free number`);
}

// Progress
const PROG = "docs/progress";
for (const f of list(PROG)) {
  if (f === "README.md") continue;
  const rel = `${PROG}/${f}`;
  if (!/^\d{4}-\d{2}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(f)) {
    fail(rel, "name must be YYYY-MM-DD-NN-<slug>.md");
    continue;
  }
  if (!/^## \S/.test(text(rel))) fail(rel, 'must start with a "## Title (…, YYYY-MM-DD)" heading');
}

// The old single files are indexes now.
for (const rel of ["docs/seo/DECISIONS.md", "docs/PROGRESS.md"]) {
  if (!fs.existsSync(path.join(root, rel))) continue;
  const extra = headings(text(rel));
  if (extra.length)
    fail(rel, `is an index and lists no entries; move "${extra[0]}" into its own file (see the README of the folder it names)`);
}

// Migrations
const MIG = "src/db/migrations";
// 0102: Phase 06 and Phase 14 merged a minute apart (#594, #601); both were rolled out and applied under these names,
// so renaming either would apply it a second time under the new name.
const KNOWN_PAIRS = new Set(["0027_bundled_import_and_video_generation.sql", "0027_seo_promotion.sql", "0102_schedule_skipped.sql", "0102_seo_markets_outcomes.sql"]);
const migrations = new Map();
for (const f of list(MIG)) {
  const m = /^(\d+)_.*\.sql$/.exec(f);
  if (!m) continue;
  migrations.set(m[1], [...(migrations.get(m[1]) ?? []), f]);
}
for (const [n, files] of migrations) {
  if (files.length > 1 && !files.every((f) => KNOWN_PAIRS.has(f)))
    fail(`${MIG}/${files.at(-1)}`, `migration number ${n} is used by ${files.join(", ")}; take the next free number`);
}

if (errors.length) {
  console.error(`Numbering check failed:\n  ${errors.join("\n  ")}`);
  process.exit(1);
}
console.log(
  `Numbering OK: ${byNumber.size} decisions, ${list(PROG).filter((f) => f !== "README.md").length} progress entries, ` +
    `${migrations.size} migration numbers.`,
);
