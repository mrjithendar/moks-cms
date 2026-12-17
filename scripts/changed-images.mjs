#!/usr/bin/env node
/**
 * Which release images a set of changed files touches (D-117). One repository path per line on stdin; prints
 * `website=true|false`, `crews=true|false`, and `lab=true|false`, ready for $GITHUB_OUTPUT.
 *
 *   git diff --name-only <from> <to> | node scripts/changed-images.mjs
 *
 * website  ghcr.io/mrjithendar/moks-cms, the root Dockerfile: the web app. Its build context is the whole repository
 *          minus .dockerignore, so any path not named below is the website's.
 * crews    ghcr.io/mrjithendar/moks-cms-runner, seo-agent/Dockerfile: the SEO agent, its CrewAI flows, run pods and
 *          dispatcher. seo-agent/ (except its tests, scripts and Dockerfile.lab) and the smoke scripts that check it.
 * lab      ghcr.io/mrjithendar/moks-cms-lab, seo-agent/Dockerfile.lab: ephemeral command-verification lab container
 *          (the tools on seo-agent/app/data/lab_tools.toml, freeze, agg, lab_runner.py). The list is shared: the agent
 *          tells the article writer what it holds.
 * neither  docs, Markdown, the Linux Lab runner (lab-runner/), the site template, Claude's files, the agent's tests and scripts, workflows other than
 *          ci-moks-cms.yml, and scripts the images never contain (and their tests, scripts/tests).
 * all      .github/workflows/ci-moks-cms.yml itself (how the images are built).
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
  /^scripts\/(build-alerts\.py|check-conflict-copies\.sh|rollout-update\.py)$/,
  /^scripts\/tests\//,
  // The Linux Lab runner (D-404) is installed on linux-lab by Ansible from this repository, not shipped in an image.
  /^lab-runner\//,
];
const LAB_ONLY = [/^seo-agent\/Dockerfile\.lab$/, /^seo-agent\/lab\//, /^seo-agent\/app\/tool_cache(_r2)?\.py$/, /^seo-agent\/app\/tool_mirrors\.py$/];
const LAB_SHARED = [
  /^seo-agent\/app\/lab_runner\.py$/,
  /^seo-agent\/app\/lab_packages\.py$/,
  /^seo-agent\/app\/(lineage|redaction)\.py$/,
  /^seo-agent\/app\/tool_mirrors_(apt|registry)\.py$/,
  /^seo-agent\/app\/execution\/(lab|lab_tools|lab_pool|lab_emulators|lab_session|lab_qemu|lab_markers|lab_build|lab_vcluster|lab_placement|lab_probes|lab_recipes|lab_recipe_runner|jobs|kube)\.py$/,
  /^seo-agent\/app\/data\/lab_(tools|emulators)\.toml$/,
  /^seo-agent\/app\/data\/lab_recipes\//,
  /^seo-agent\/app\/tools\/__init__\.py$/,
];
const CREWS = [/^seo-agent\//, /^scripts\/smoke-(runner|seo-agent)-image\.sh$/];

/** @param {string} path */
export function imagesOf(path) {
  if (path === ".github/workflows/ci-moks-cms.yml") return { website: true, crews: true, lab: true };
  if (path.startsWith(".github/") || NEITHER.some((re) => re.test(path))) return { website: false, crews: false, lab: false };
  if (LAB_ONLY.some((re) => re.test(path))) return { website: false, crews: false, lab: true };
  if (LAB_SHARED.some((re) => re.test(path))) return { website: false, crews: true, lab: true };
  if (CREWS.some((re) => re.test(path))) return { website: false, crews: true, lab: false };
  return { website: true, crews: false, lab: false };
}

/** @param {string[]} paths */
export function classify(paths) {
  const out = { website: false, crews: false, lab: false };
  for (const raw of paths) {
    const path = raw.trim();
    if (!path) continue;
    const hit = imagesOf(path);
    out.website ||= hit.website;
    out.crews ||= hit.crews;
    out.lab ||= hit.lab;
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { website, crews, lab } = classify(readFileSync(0, "utf8").split("\n"));
  process.stdout.write(`website=${website}\ncrews=${crews}\nlab=${lab}\n`);
}
