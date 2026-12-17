import fs from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";

/**
 * Agent SLI/SLO specification (KAN-207, D-412): docs/slo/agent-slos.yml, validated here. The recording rules, the alerts
 * (rules.ts), the Grafana dashboard (dashboard.ts) and the offline evaluator (evaluate.ts) are all derived from it, so
 * a formula, window or target lives in one place and its version travels with every artefact.
 *
 * Pure apart from `loadSloSpec`, which reads the file. No network, no database.
 */

export const SLO_SPEC_FILE = "docs/slo/agent-slos.yml";
export const SLO_RULES_FILE = "docs/slo/prometheus-rules.yml";
export const SLO_DASHBOARD_FILE = "docs/slo/grafana/agent-slos.json";

const duration = z.string().regex(/^\d+(m|h|d)$/, "a duration like 30m, 6h or 7d");
const severity = z.enum(["info", "warning", "critical"]);
const objective = z.object({ op: z.enum([">=", "<="]), target: z.number().finite(), unit: z.enum(["seconds", "usd"]).optional() });
const burnWindow = z.object({ long: duration, short: duration, factor: z.number().positive(), for: duration, severity });
const id = z.string().regex(/^[a-z][a-z0-9_]*$/);
const alertName = z.string().regex(/^[A-Z][A-Za-z0-9]*$/);

const common = {
  id,
  name: z.string().min(3),
  version: z.number().int().positive(),
  owner: z.string().min(2),
  description: z.string().min(10),
  window: duration,
  exclusions: z.array(z.string().min(3)).min(1),
  objective,
  min_samples: z.number().int().positive(),
  runbook_anchor: z.string().regex(/^[a-z0-9-]+$/),
};

const hasWindow = (s: string) => s.includes("[$window]");

export const ratioSli = z.object({
  ...common,
  kind: z.literal("ratio"),
  good: z.string().refine(hasWindow, "good must use [$window]"),
  valid: z.string().refine(hasWindow, "valid must use [$window]"),
  alert: z.object({ type: z.literal("burn_rate"), name: alertName, min_samples: z.number().int().positive(), fast: burnWindow, slow: burnWindow }),
});

export const thresholdSli = z.object({
  ...common,
  kind: z.literal("threshold"),
  value: z.string().refine(hasWindow, "value must use [$window]"),
  samples: z.string().refine(hasWindow, "samples must use [$window]"),
  alert: z.object({ type: z.literal("threshold"), name: alertName, for: duration, severity }),
});

export const sloSpecSchema = z
  .object({
    version: z.string().regex(/^\d{4}-\d{2}-\d{2}\.\d+$/, "YYYY-MM-DD.N"),
    ticket: z.string().regex(/^KAN-\d+$/),
    decision: z.string().regex(/^D-\d+$/),
    runbook: z.string().url().startsWith("https://"),
    slis: z.array(z.discriminatedUnion("kind", [ratioSli, thresholdSli])).min(1),
  })
  .superRefine((spec, ctx) => {
    const ids = new Set<string>();
    const alerts = new Set<string>();
    for (const [i, s] of spec.slis.entries()) {
      if (ids.has(s.id)) ctx.addIssue({ code: "custom", path: ["slis", i, "id"], message: `duplicate SLI id ${s.id}` });
      ids.add(s.id);
      if (alerts.has(s.alert.name)) ctx.addIssue({ code: "custom", path: ["slis", i, "alert", "name"], message: `duplicate alert name ${s.alert.name}` });
      alerts.add(s.alert.name);
      if (s.kind === "ratio" && (s.objective.target <= 0 || s.objective.target >= 1 || s.objective.op !== ">=")) {
        ctx.addIssue({ code: "custom", path: ["slis", i, "objective"], message: "a ratio SLO is a target between 0 and 1 with >=" });
      }
      if (s.kind === "ratio") {
        for (const w of ["fast", "slow"] as const) {
          // The error-ratio threshold (factor × budget) must stay below 1 or the alert can never fire.
          if (s.alert[w].factor * (1 - s.objective.target) >= 1) ctx.addIssue({ code: "custom", path: ["slis", i, "alert", w, "factor"], message: "factor × error budget must be < 1" });
          if (seconds(s.alert[w].short) >= seconds(s.alert[w].long)) ctx.addIssue({ code: "custom", path: ["slis", i, "alert", w], message: "the short window must be shorter than the long one" });
        }
      }
    }
  });

export type SloSpec = z.infer<typeof sloSpecSchema>;
export type Sli = SloSpec["slis"][number];
export type RatioSli = Extract<Sli, { kind: "ratio" }>;
export type ThresholdSli = Extract<Sli, { kind: "threshold" }>;

/** A Prometheus-style duration (30m, 6h, 7d) in seconds. */
export function seconds(d: string): number {
  const m = /^(\d+)(m|h|d)$/.exec(d);
  if (!m) throw new Error(`not a duration: ${d}`);
  return Number(m[1]) * { m: 60, h: 3600, d: 86400 }[m[2] as "m" | "h" | "d"];
}

/** Parses and validates the spec's YAML text; throws with every problem listed. */
export function parseSloSpec(text: string): SloSpec {
  const r = sloSpecSchema.safeParse(parse(text));
  if (!r.success) throw new Error(`invalid SLO spec:\n${r.error.issues.map((i) => `- ${i.path.join(".")}: ${i.message}`).join("\n")}`);
  return r.data;
}

export function loadSloSpec(root = process.cwd()): SloSpec {
  return parseSloSpec(fs.readFileSync(path.join(root, SLO_SPEC_FILE), "utf8"));
}

/** Whether `value` meets the objective. */
export function meets(objective: SloSpec["slis"][number]["objective"], value: number): boolean {
  return objective.op === ">=" ? value >= objective.target : value <= objective.target;
}
