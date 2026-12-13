#!/usr/bin/env node
/**
 * Splits the two old single-file logs into one file per entry, so two pull requests never edit the same file:
 *
 *   docs/seo/DECISIONS.md  →  docs/seo/decisions/D-NNN-<slug>.md   (one per "## D-NNN Title" section)
 *   docs/PROGRESS.md       →  docs/progress/YYYY-MM-DD-NN-<slug>.md (one per "## Title (…, YYYY-MM-DD, …)" entry)
 *
 * The text of each entry is copied verbatim (trailing blank lines and the "---" separators between the old version
 * blocks dropped), except that relative markdown links get a "../" in front: the entry is one folder deeper now. NNN is the decision number padded to three digits so `ls` sorts them; NN numbers the entries of one
 * day, 01 being the oldest (the old log was newest first). Afterwards the old file is replaced by the short index that
 * already exists in git (it lists no entries, so it never conflicts).
 *
 * Re-runnable: a decision file is keyed by its number and a progress file by its text, so running it again over a
 * source that gained entries (a branch rebased onto a master that still had the big files) adds the new ones and
 * rewrites the rest unchanged. The text outside the entries (title, preamble, the "# vN" block headings) is not
 * written anywhere; it lives in docs/seo/decisions/README.md and the script warns when such a line is missing there.
 *
 *   node scripts/split-docs.mjs                       # split the working-tree files (if they still hold entries)
 *   node scripts/split-docs.mjs --from-git <ref>      # split the files as they are at <ref>, e.g. origin/master
 *   node scripts/split-docs.mjs --from-file decisions=<path> --from-file progress=<path>
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const DECISIONS = "docs/seo/DECISIONS.md";
const PROGRESS = "docs/PROGRESS.md";
const DECISIONS_DIR = "docs/seo/decisions";
const PROGRESS_DIR = "docs/progress";

/** Lowercase words joined by "-", at most `max` characters, cut at a word boundary. */
export function slugify(title, max = 60) {
  const words = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/['’`"]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  let slug = "";
  for (const w of words) {
    const next = slug ? `${slug}-${w}` : w;
    if (next.length > max && slug) break;
    slug = next.slice(0, max);
  }
  return slug || "entry";
}

/** Drops one trailing "(…)" group: the date/ticket note of a heading is not part of its name. */
const withoutTrailingNote = (title) => title.replace(/\s*\([^()]*(\([^()]*\)[^()]*)*\)\s*$/, "").trim() || title;

/**
 * Cuts markdown into level-2 sections. Returns { outside: lines not in any section, sections: [{ heading, lines }] }.
 * A section ends at the next "## " or "# " heading outside a code fence.
 */
function sections(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const outside = [];
  const out = [];
  let current = null;
  let fence = null;
  for (const line of lines) {
    const f = /^\s*(```+|~~~+)/.exec(line);
    if (f) fence = fence === null ? f[1][0] : fence === f[1][0] ? null : fence;
    if (fence === null && !f && /^## /.test(line)) {
      current = { heading: line, lines: [line] };
      out.push(current);
      continue;
    }
    if (fence === null && /^# /.test(line)) current = null;
    if (current) current.lines.push(line);
    else outside.push(line);
  }
  for (const s of out) {
    while (s.lines.length && /^(\s*|---)$/.test(s.lines.at(-1))) s.lines.pop();
    s.text = `${s.lines.join("\n")}\n`;
  }
  return { outside: outside.filter((l) => !/^(\s*|---)$/.test(l)), sections: out };
}

function read(source, rel) {
  if (source.file) return fs.readFileSync(source.file, "utf8");
  if (source.ref) return execFileSync("git", ["show", `${source.ref}:${rel}`], { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 });
  return fs.readFileSync(path.join(root, rel), "utf8");
}

/** `[x](FLOWS.md)` → `[x](../FLOWS.md)`: links relative to the old file's folder, seen from the new subfolder. */
export const oneFolderDeeper = (text) =>
  text.replace(/\]\((?![a-z][a-z0-9+.-]*:|#|\/|<)([^)\s]+)((?:\s+"[^"]*")?)\)/gi, "](../$1$2)");

const pad = (n, width) => String(n).padStart(width, "0");

function writeIfChanged(file, text, stats) {
  const abs = path.join(root, file);
  if (fs.existsSync(abs) && fs.readFileSync(abs, "utf8") === text) {
    stats.same++;
    return;
  }
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
  stats.written++;
}

function splitDecisions(text) {
  const { outside, sections: all } = sections(text);
  const stats = { entries: 0, written: 0, same: 0, removed: 0, duplicates: [] };
  const byNumber = new Map();
  for (const s of all) {
    const m = /^## D-(\d+)\s+(.*)$/.exec(s.heading);
    if (!m) throw new Error(`${DECISIONS}: a level-2 heading that is not a decision: ${s.heading}`);
    const n = Number(m[1]);
    const seen = byNumber.get(n);
    if (seen) {
      if (seen.text !== s.text) throw new Error(`D-${m[1]} appears twice with different text: renumber one first`);
      stats.duplicates.push(`D-${m[1]}`);
      continue;
    }
    byNumber.set(n, { text: s.text, name: `D-${pad(n, 3)}-${slugify(withoutTrailingNote(m[2]))}.md` });
  }
  const dir = path.join(root, DECISIONS_DIR);
  const existing = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  for (const [n, { text: body, name }] of byNumber) {
    for (const f of existing) {
      const m = /^D-(\d+)-.*\.md$/.exec(f);
      if (m && Number(m[1]) === n && f !== name) {
        fs.rmSync(path.join(dir, f));
        stats.removed++;
      }
    }
    writeIfChanged(path.join(DECISIONS_DIR, name), oneFolderDeeper(body), stats);
    stats.entries++;
  }
  return { stats, outside };
}

function splitProgress(text) {
  const { outside, sections: all } = sections(text);
  const stats = { entries: 0, written: 0, same: 0, removed: 0, duplicates: [] };
  const perDay = new Map();
  const files = new Map(); // text as written → name
  // Oldest first, so 01 is the first entry of a day and new entries on top of the old log only add numbers.
  for (const s of [...all].reverse()) {
    const date = /\b(\d{4}-\d{2}-\d{2})\b/.exec(s.heading)?.[1];
    if (!date) throw new Error(`${PROGRESS}: an entry heading without a YYYY-MM-DD date: ${s.heading}`);
    const body = oneFolderDeeper(s.text);
    if (files.has(body)) {
      stats.duplicates.push(s.heading);
      continue;
    }
    const nn = (perDay.get(date) ?? 0) + 1;
    perDay.set(date, nn);
    const title = withoutTrailingNote(s.heading.replace(/^##\s+/, ""));
    files.set(body, `${date}-${pad(nn, 2)}-${slugify(title)}.md`);
  }
  const dir = path.join(root, PROGRESS_DIR);
  const names = new Set(files.values());
  // A file holding the same text under another name was written by an earlier run (numbering moved): drop it.
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (f === "README.md" || names.has(f)) continue;
    const body = fs.readFileSync(path.join(dir, f), "utf8");
    if (files.has(body)) {
      fs.rmSync(path.join(dir, f));
      stats.removed++;
    }
  }
  for (const [body, name] of files) {
    writeIfChanged(path.join(PROGRESS_DIR, name), body, stats);
    stats.entries++;
  }
  return { stats, outside };
}

function parseArgs(argv) {
  const source = { decisions: {}, progress: {} };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--from-git") {
      source.decisions.ref = source.progress.ref = argv[++i];
    } else if (argv[i] === "--from-file") {
      const [kind, file] = String(argv[++i]).split("=");
      if (!source[kind] || !file) throw new Error("--from-file decisions=<path> or progress=<path>");
      source[kind].file = path.resolve(file);
    } else {
      throw new Error(`unknown argument ${argv[i]}`);
    }
  }
  return source;
}

/** Puts the short index back when the working-tree file still holds entries (HEAD has the index after the split). */
function restoreIndex(rel, source) {
  if (source.ref || source.file) return;
  let index;
  try {
    index = execFileSync("git", ["show", `HEAD:${rel}`], { cwd: root, encoding: "utf8" });
  } catch {
    index = null;
  }
  if (index && sections(index).sections.length === 0) fs.writeFileSync(path.join(root, rel), index);
  else console.log(`  ${rel}: no index in HEAD yet; replace the file with the index by hand`);
}

function main() {
  const source = parseArgs(process.argv.slice(2));
  const readme = fs.existsSync(path.join(root, DECISIONS_DIR, "README.md"))
    ? fs.readFileSync(path.join(root, DECISIONS_DIR, "README.md"), "utf8")
    : "";
  for (const [kind, rel, split] of [
    ["decisions", DECISIONS, splitDecisions],
    ["progress", PROGRESS, splitProgress],
  ]) {
    let text;
    try {
      text = read(source[kind], rel);
    } catch {
      console.log(`${rel}: not found, nothing to split`);
      continue;
    }
    if (sections(text).sections.length === 0) {
      console.log(`${rel}: already an index (no entries), nothing to split`);
      continue;
    }
    const { stats, outside } = split(text);
    console.log(
      `${rel}: ${stats.entries} entries → ${kind === "decisions" ? DECISIONS_DIR : PROGRESS_DIR}/ ` +
        `(${stats.written} written, ${stats.same} unchanged, ${stats.removed} renamed away)` +
        (stats.duplicates.length ? `; identical duplicates kept once: ${stats.duplicates.join(", ")}` : ""),
    );
    if (kind === "decisions") {
      const missing = outside.filter((l) => !readme.includes(l.replace(/^#+\s*/, "")));
      if (missing.length) console.log(`  text outside the entries, not in ${DECISIONS_DIR}/README.md:\n    ${missing.join("\n    ")}`);
    } else if (outside.some((l) => !/^# Progress log/.test(l))) {
      console.log(`  text outside the entries, not written:\n    ${outside.join("\n    ")}`);
    }
    restoreIndex(rel, source[kind]);
  }
}

main();
