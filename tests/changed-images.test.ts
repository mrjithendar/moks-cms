// scripts/changed-images.mjs (D-117): which release image a change touches. A wrong answer either releases an image for
// nothing or, worse, leaves a changed one unreleased, so every class of path is pinned here.
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

function images(...paths: string[]): { website: boolean; crews: boolean; lab: boolean } {
  const r = spawnSync(process.execPath, ["scripts/changed-images.mjs"], { input: paths.join("\n") + "\n", encoding: "utf8" });
  expect(r.status, r.stderr).toBe(0);
  const out = Object.fromEntries(r.stdout.trim().split("\n").map((line) => line.split("=")));
  return { website: out.website === "true", crews: out.crews === "true", lab: out.lab === "true" };
}

describe("changed-images", () => {
  it("sends the web app, its Dockerfile and its build context to the website image", () => {
    for (const p of ["src/app/page.tsx", "Dockerfile", ".dockerignore", "package-lock.json", "public/favicon.ico", "tests/fixtures/site/site.json", "scripts/smoke-site-image.sh", "image-size-baseline.json", "migrations/0050_x.sql"]) {
      expect(images(p), p).toEqual({ website: true, crews: false, lab: false });
    }
  });

  it("sends the agent and its smoke scripts to the crews image", () => {
    for (const p of ["seo-agent/app/main.py", "seo-agent/Dockerfile", "seo-agent/uv.lock", "seo-agent/pyproject.toml", "seo-agent/.dockerignore", "scripts/smoke-runner-image.sh", "scripts/smoke-seo-agent-image.sh"]) {
      expect(images(p), p).toEqual({ website: false, crews: true, lab: false });
    }
  });

  it("sends Dockerfile.lab to lab and shared lab runner code to crews + lab", () => {
    expect(images("seo-agent/Dockerfile.lab")).toEqual({ website: false, crews: false, lab: true });
    expect(images("seo-agent/lab/python-base.txt")).toEqual({ website: false, crews: false, lab: true });
    expect(images("seo-agent/app/tool_cache.py")).toEqual({ website: false, crews: false, lab: true });
    for (const p of [
      "seo-agent/app/lab_runner.py",
      "seo-agent/app/execution/lab.py",
      "seo-agent/app/execution/lab_tools.py",
      "seo-agent/app/data/lab_tools.toml",
      "seo-agent/app/execution/lab_emulators.py",
      "seo-agent/app/data/lab_emulators.toml",
      "seo-agent/app/execution/lab_probes.py",
      "seo-agent/app/data/lab_recipes/browser-screenshot.toml",
      "seo-agent/app/tools/__init__.py",
    ]) {
      expect(images(p), p).toEqual({ website: false, crews: true, lab: true });
    }
  });

  it("releases nothing for docs, the agent's tests and scripts, or other workflows", () => {
    for (const p of ["docs/seo/EXECUTION.md", "README.md", "seo-agent/README.md", "LICENSE", "sites/example.com/site.json", ".claude/skills/x.md", "seo-agent/tests/test_x.py", "seo-agent/scripts/eval.py", ".github/workflows/ci-repo.yml", ".github/dependabot.yml", "scripts/check-conflict-copies.sh", "scripts/build-alerts.py", "scripts/rollout-update.py", "scripts/tests/test_rollout_update.py", "lab-runner/moks_lab_runner/cli.py", ".github/actions/contabo-k3s-api/action.yml"]) {
      expect(images(p), p).toEqual({ website: false, crews: false, lab: false });
    }
  });

  it("rebuilds all when the build itself changes, and adds up a mixed change", () => {
    expect(images(".github/workflows/ci-moks-cms.yml")).toEqual({ website: true, crews: true, lab: true });
    expect(images("docs/a.md", "seo-agent/app/x.py")).toEqual({ website: false, crews: true, lab: false });
    expect(images("src/lib/x.ts", "seo-agent/app/x.py")).toEqual({ website: true, crews: true, lab: false });
    expect(images()).toEqual({ website: false, crews: false, lab: false });
  });
});

describe("every file the lab image copies releases the lab image", () => {
  // 2026-12-14: lab_build.py (the docker shim), lab_session.py, lab_markers.py and lab_qemu.py were copied by
  // Dockerfile.lab but missing here, so #515's shim fix released no lab image. Read the Dockerfile so a new COPY is covered.
  it("covers each COPY source of seo-agent/Dockerfile.lab", async () => {
    const { readFileSync } = await import("node:fs");
    const sources = readFileSync("seo-agent/Dockerfile.lab", "utf8")
      .split("\n")
      .filter((l) => /^COPY\s/.test(l) && !/--from=/.test(l))
      .flatMap((l) => l.replace(/^COPY\s+/, "").split(/\s+/).filter((w) => w && !w.startsWith("--")).slice(0, -1))
      .map((src) => `seo-agent/${src.replace(/\*.*$/, "x.txt").replace(/\/$/, "/x")}`);
    expect(sources.length).toBeGreaterThan(10);
    for (const p of sources) expect(images(p).lab, p).toBe(true);
  });
});
