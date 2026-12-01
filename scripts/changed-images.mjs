#!/usr/bin/env node
/**
 * Which release images a set of changed files touches (D-117). One repository path per line on stdin; prints
 * `website=true|false` and `crews=true|false`, ready for $GITHUB_OUTPUT.
 *
 *   git diff --name-only <from> <to> | node scripts/changed-images.mjs
 *
 * website  ghcr.io/mrjithendar/moks-cms, the root Dockerfile: the web app. Its build context is the whole repository
 *          minus .dockerignore, so any path not named below is the website's.
 * crews    ghcr.io/mrjithendar/moks-cms-runner, seo-agent/Dockerfile: the SEO agent, its CrewAI flows, run pods and
 *          dispatcher. seo-agent/ (except its tests and scripts) and the smoke scripts that check that image.
 * neither  docs, Markdown, the site template, Claude's files, the agent's tests and scripts, workflows other than
 *          ci-moks-cms.yml, and scripts the images never contain.
 * both     .github/workflows/ci-moks-cms.yml itself (how the images are built).
 *
 * Plain Node, no packages: ci-moks-cms.yml runs it before anything is installed. tests/changed-images.test.ts.
 */
import { readFileSync } from "node:fs";

const NEITHER = [
  /^docs\//,
  /\.md$/,
  /^LICENSE$/,
  /^sites\//,
  /^\.claude\//,
  /^seo-agent\/(tests|scripts)\//,
  /^scripts\/(build-alerts\.py|check-conflict-copies\.sh)$/,
];
const CREWS = [/^seo-agent\//, /^scripts\/smoke-(runner|seo-agent)-image\.sh$/];

/** @param {string} path */
export function imagesOf(path) {
  if (path === ".github/workflows/ci-moks-cms.yml") return { website: true, crews: true };
  if (path.startsWith(".github/") || NEITHER.some((re) => re.test(path))) return { website: false, crews: false };
  if (CREWS.some((re) => re.test(path))) return { website: false, crews: true };
  return { website: true, crews: false };
}

/** @param {string[]} paths */
export function classify(paths) {
  const out = { website: false, crews: false };
  for (const raw of paths) {
    const path = raw.trim();
    if (!path) continue;
    const hit = imagesOf(path);
    out.website ||= hit.website;
    out.crews ||= hit.crews;
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { website, crews } = classify(readFileSync(0, "utf8").split("\n"));
  process.stdout.write(`website=${website}\ncrews=${crews}\n`);
}
