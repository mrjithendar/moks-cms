import { createHash } from "node:crypto";
import { Document, parse as parseYaml, Scalar, visit } from "yaml";
import { z } from "zod";
import {
  agentSchema,
  BUNDLE_FORMAT,
  BUNDLE_KIND,
  categorySchema,
  crewSchema,
  editable,
  emptyConfig,
  flowSchema,
  guardrailSchema,
  idOf,
  IMPORTABLE,
  KINDS,
  ref,
  scheduleSchema,
  skillSchema,
  sourceSchema,
  stable,
  taskSchema,
  toolSchema,
  type CrewConfig,
  type Kind,
} from "./model";

/**
 * The bundle as files (crewconfig/ in the site's repository) and back. Format 3 (D-120):
 *
 *   manifest.json          kind, format, source, checksum, counts, what is not covered (written by the export)
 *   README.md              what is here and how it is used (generated)
 *   crews/<key>.yaml       one crew with its agents and tasks inline (backstory, instructions as block text)
 *   flows/<key>.yaml       flows defined here: step flows (spec) and content flows
 *   builtin-flows.yaml     flows defined in code: their editable fields only
 *   skills/<name>.md       one skill: front matter, then its instructions
 *   categories.yaml  schedules.yaml  sources.yaml
 *   reference.yaml         read-only: tools, guardrails, and what each code flow takes and how it starts
 *   schemas/*.schema.json  JSON Schema of every file kind, for editors and the repository's own check
 *
 * A value equal to its default is left out when written and filled back in when read, so checksums and plans are the
 * same as format 2's. Format 2 (agents/<crew>/<agent>.md, tasks/<crew>/<task>.md, skills/<name>/SKILL.md, one folder
 * per collection) is still read; an export always writes format 3. Parsing is data only: YAML's core schema (no custom
 * tags, no merge keys), a cap on aliases, unique keys, and every item through its zod schema.
 */

export type Files = Record<string, string>;
/** `ref` ("crews:editorial"): the item it is about, when there is one (an import can then leave that item out). */
export type Issue = { path: string; severity: "error" | "warning"; message: string; ref?: string };

export const LIMITS = { files: 2000, fileBytes: 256 * 1024, totalBytes: 8 * 1024 * 1024 } as const;

const KEY_RE = "[a-z][a-z0-9_]{1,39}";
const SLUG_RE = "[a-z0-9]+(?:-[a-z0-9]+)*";

/** Format 3: one file per collection, at the root. */
const COLLECTIONS: Partial<Record<Kind, string>> = { categories: "categories.yaml", schedules: "schedules.yaml", sources: "sources.yaml" };
export const BUILTIN_FLOWS = "builtin-flows.yaml";
export const REFERENCE = "reference.yaml";
const CREW_FILE = new RegExp(`^crews/(${KEY_RE})\\.yaml$`);
const FLOW_FILE = new RegExp(`^flows/(${KEY_RE})\\.yaml$`);
const SKILL_FILE = new RegExp(`^skills/(${SLUG_RE})\\.md$`);

/** Format 2 (read only): a folder per collection, a file per agent, task and skill. */
const V2_COLLECTIONS: Partial<Record<Kind, string>> = {
  categories: "categories/categories.yaml",
  schedules: "schedules/schedules.yaml",
  sources: "sources/sources.yaml",
  tools: "tools/tools.yaml",
  guardrails: "prompts/guardrails.yaml",
};
const V2_BY_COLLECTION = new Map(Object.entries(V2_COLLECTIONS).map(([k, p]) => [p, k as Kind]));
const V2_PATTERNS: { kind: Kind; re: RegExp; ids: (m: RegExpMatchArray) => Record<string, string> }[] = [
  { kind: "crews", re: CREW_FILE, ids: (m) => ({ key: m[1]! }) },
  { kind: "flows", re: FLOW_FILE, ids: (m) => ({ key: m[1]! }) },
  { kind: "agents", re: new RegExp(`^agents/(${KEY_RE})/(${KEY_RE})\\.md$`), ids: (m) => ({ crew: m[1]!, key: m[2]! }) },
  { kind: "tasks", re: new RegExp(`^tasks/(${KEY_RE})/(${KEY_RE})\\.md$`), ids: (m) => ({ crew: m[1]!, key: m[2]! }) },
  { kind: "skills", re: new RegExp(`^skills/(${SLUG_RE})/SKILL\\.md$`), ids: (m) => ({ name: m[1]! }) },
];
/** Paths only format 2 has (crews/ and flows/ files exist in both). */
const V2_ONLY = (p: string) => V2_BY_COLLECTION.has(p) || V2_PATTERNS.some((x) => x.kind !== "crews" && x.kind !== "flows" && x.re.test(p));

/** The file an item lives in (format 3). Agents and tasks live in their crew's file. */
export function pathOf(kind: Kind, item: Record<string, unknown>): string {
  const c = COLLECTIONS[kind];
  if (c) return c;
  if (kind === "tools" || kind === "guardrails") return REFERENCE;
  if (kind === "crews") return `crews/${item.key}.yaml`;
  if (kind === "agents" || kind === "tasks") return `crews/${item.crew}.yaml`;
  if (kind === "flows") return item.definition === "code" ? BUILTIN_FLOWS : `flows/${item.key}.yaml`;
  return `skills/${item.name}.md`;
}

/**
 * Which kind a path holds, or null (manifest, README, schemas and anything else). Format 2 paths are recognised too, so
 * a write to Git that converts a folder removes them.
 */
export function kindOfPath(path: string): Kind | null {
  const c = Object.entries(COLLECTIONS).find(([, p]) => p === path)?.[0] as Kind | undefined;
  if (c) return c;
  if (path === BUILTIN_FLOWS) return "flows";
  if (path === REFERENCE) return "tools";
  if (CREW_FILE.test(path)) return "crews";
  if (FLOW_FILE.test(path)) return "flows";
  if (SKILL_FILE.test(path)) return "skills";
  return V2_BY_COLLECTION.get(path) ?? V2_PATTERNS.find((p) => p.re.test(path))?.kind ?? null;
}

/** Where a format 2 file's content goes in format 3 (null: the path is not a format 2 one). */
export function newPlaceOf(path: string): string | null {
  const coll = V2_BY_COLLECTION.get(path);
  if (coll) return coll === "tools" || coll === "guardrails" ? REFERENCE : COLLECTIONS[coll]!;
  const p = V2_PATTERNS.find((x) => x.kind !== "crews" && x.kind !== "flows" && x.re.test(path));
  if (!p) return null;
  const m = path.match(p.re)!;
  if (p.kind === "agents") return `crews/${m[1]}.yaml (its agents list)`;
  if (p.kind === "tasks") return `crews/${m[1]}.yaml (its tasks list)`;
  return `skills/${m[1]}.md`;
}

// --- defaults -------------------------------------------------------------------------------------------------------------

type AnyZod = z.ZodType & { def: { type: string; innerType?: AnyZod; shape?: Record<string, AnyZod> } };
const objectOf = (s: AnyZod): z.ZodObject | null => {
  let cur: AnyZod | undefined = s;
  while (cur && ["optional", "nullable", "default"].includes(cur.def.type)) cur = cur.def.innerType;
  return cur && cur.def.type === "object" ? (cur as unknown as z.ZodObject) : null;
};

/**
 * `item` without the values its schema fills in when they are left out (a null model, an empty tag list, enabled: true,
 * …), in nested objects too. Reading the file through the same schema gives `item` back exactly.
 */
export function omitDefaults(schema: z.ZodObject, item: Record<string, unknown>): Record<string, unknown> {
  const shape = schema.shape as Record<string, AnyZod>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(item)) {
    if (v === undefined) continue;
    const field = shape[k];
    if (!field) {
      out[k] = v;
      continue;
    }
    const d = field.safeParse(undefined);
    if (d.success && d.data !== undefined && stable(d.data) === stable(v)) continue;
    const inner = objectOf(field);
    out[k] = inner && v && typeof v === "object" && !Array.isArray(v) ? omitDefaults(inner, v as Record<string, unknown>) : v;
  }
  return out;
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** The checksum of what an import compares for one item (read-only fields left out, see model.ts `editable`). */
export const itemChecksum = (kind: Kind, item: unknown) => sha256(stable(editable(kind, item)));

/** "kind:id" → checksum of every importable item: what drift detection compares. */
export function itemChecksums(config: CrewConfig): Record<string, string> {
  const out: Record<string, string> = {};
  for (const kind of IMPORTABLE) for (const item of config[kind] as unknown[]) out[ref(kind, idOf(kind, item))] = itemChecksum(kind, item);
  return out;
}

/** One checksum for the whole importable configuration: the "configuration version" the console shows. */
export function configChecksum(config: CrewConfig): string {
  const sums = itemChecksums(config);
  return sha256(
    Object.keys(sums)
      .sort()
      .map((k) => `${k}=${sums[k]}`)
      .join("\n"),
  );
}

// --- the manifest -----------------------------------------------------------------------------------------------------

export type ManifestMeta = {
  source: string;
  exportedAt: string;
  cmsVersion: string;
  agentVersion: string | null;
  unsupported: { component: string; reason: string }[];
};

/** Format 3 writes kind … unsupported only; the rest is format 2's, still read. */
export const manifestSchema = z
  .object({
    kind: z.literal(BUNDLE_KIND),
    format: z.number().int().min(1),
    min_format: z.number().int().min(1).optional(),
    generator: z.string().max(100).optional(),
    exported_at: z.string().max(40).optional(),
    source: z.string().max(200).optional(),
    app: z.object({ cms: z.string().max(100), agent: z.string().max(100).nullable() }).partial().optional(),
    checksum: z.string().max(64).optional(),
    counts: z.record(z.string(), z.number()).optional(),
    unsupported: z.array(z.object({ component: z.string().max(200), reason: z.string().max(1000) }).strict()).optional(),
    inventory: z.record(z.string(), z.array(z.string())).optional(),
    dependencies: z.record(z.string(), z.unknown()).optional(),
    compatibility: z.record(z.string(), z.unknown()).optional(),
    items: z.record(z.string(), z.string()).optional(),
    files: z.array(z.object({ path: z.string().max(300), sha256: z.string().max(64) }).strict()).optional(),
  })
  .strict();
export type Manifest = z.output<typeof manifestSchema>;

function manifestOf(config: CrewConfig, meta: ManifestMeta): Manifest {
  return {
    kind: BUNDLE_KIND,
    format: BUNDLE_FORMAT,
    min_format: BUNDLE_FORMAT,
    generator: "moks-cms",
    exported_at: meta.exportedAt,
    source: meta.source,
    app: { cms: meta.cmsVersion, agent: meta.agentVersion },
    checksum: configChecksum(config),
    counts: Object.fromEntries(KINDS.map((k) => [k.kind, (config[k.kind] as unknown[]).length])),
    unsupported: meta.unsupported,
  };
}

// --- the file kinds of format 3 -------------------------------------------------------------------------------------------

const agentEntry = agentSchema.omit({ crew: true });
const taskEntry = taskSchema.omit({ crew: true });
/** crews/<key>.yaml: the crew, its agents and its tasks in the order they run. */
export const crewFileSchema = crewSchema
  .omit({ agents: true, tasks: true })
  .extend({ agents: z.array(agentEntry).min(1).max(12), tasks: z.array(taskEntry).min(1).max(12) })
  .strict();
/** flows/<key>.yaml: a flow defined here (a code flow is an entry of builtin-flows.yaml). */
export const flowFileSchema = flowSchema.omit({ runtime: true }).extend({ definition: z.enum(["spec", "content"]) }).strict();
/** One entry of builtin-flows.yaml: what an admin may change about a flow defined in code. */
export const builtinFlowSchema = flowSchema.pick({ key: true, label: true, description: true, categories: true, tags: true, enabled: true, disabled_reason: true }).strict();
const START = flowSchema.shape.start;
const runtimeShape = { inputs_schema: z.record(z.string(), z.unknown()), schedulable: z.boolean(), approval_only: z.boolean(), mcp: z.boolean(), flow_step: z.boolean() };
/** One code flow in reference.yaml: how it may start, the crews it runs, its inputs (read-only, from the SEO agent). */
export const referenceFlowSchema = z
  .object({ key: flowSchema.shape.key, start: START, crews: flowSchema.shape.crews, ...Object.fromEntries(Object.entries(runtimeShape).map(([k, v]) => [k, v.optional()])) })
  .strict();
export const referenceSchema = z
  .object({ tools: z.array(toolSchema).default([]), guardrails: z.array(guardrailSchema).default([]), flows: z.array(referenceFlowSchema).default([]) })
  .strict();
const RUNTIME_KEYS = Object.keys(runtimeShape);

// --- writing ------------------------------------------------------------------------------------------------------------

const YAML_OPTS = { lineWidth: 0, minContentWidth: 0, indentSeq: true } as const;
const BLOCK_KEYS = new Set(["backstory", "instructions"]);

/** YAML text; an agent's backstory and a task's instructions as block text, so they read and diff as prose. */
function toYaml(v: unknown): string {
  const doc = new Document(v);
  visit(doc, {
    Pair(_, pair) {
      const k = pair.key instanceof Scalar ? pair.key.value : pair.key;
      if (typeof k === "string" && BLOCK_KEYS.has(k) && pair.value instanceof Scalar && typeof pair.value.value === "string") pair.value.type = Scalar.BLOCK_LITERAL;
    },
  });
  return doc.toString(YAML_OPTS);
}

const HEADER: Partial<Record<Kind, string>> = {
  categories: "Categories crews and flows are filed under (organisation only: nothing decides how a crew or flow runs from them).",
  schedules: "When flows start: cron in the schedule's time zone (Etc/UTC when left out). A schedule's flow cannot change on import (rename it instead).",
  sources: "Content sources the content flows read, matched by URL on import.",
};
const BUILTIN_HEADER = "Flows defined in code by the SEO agent: their name, description, categories, tags and switch are editable here; what they do is code (reference.yaml lists their inputs).";
const REFERENCE_HEADER = "Read-only: the SEO agent's tools, the rules its code puts into every crew agent's system prompt, and how each flow defined in code starts and what it takes. An import only checks references against it.";

function crewHeader(c: CrewConfig["crews"][number]): string {
  return c.definition === "code"
    ? `# Crew ${c.label}: defined in code by the SEO agent. Its agents and tasks are a version on top of the code; \`code\`, and a task's \`contract\`, \`variables\` and \`output_editable\`, are read-only.\n`
    : `# Crew ${c.label}: made here or in the admin (a spec). The SEO agent checks it before every save and every run.\n`;
}

function flowHeader(f: CrewConfig["flows"][number]): string {
  if (f.definition === "content") return `# Content flow ${f.label}: finds stories or ideas in its sources and drafts them for review (runs news_job_flow).\n`;
  return `# Flow ${f.label}: steps run by the SEO agent's flow engine (custom_flow). The agent checks the steps before every save and every run.\n`;
}

/** Markdown with front matter: `meta` as YAML, then the body. */
function markdown(meta: Record<string, unknown>, body: string): string {
  return `---\n${toYaml(meta)}---\n\n${body.trimEnd()}\n`;
}

const pick = (o: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
const drop = (o: Record<string, unknown>, ...keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k, v]) => !keys.includes(k) && v !== undefined));

/** The item files of format 3 (collections, crews, flows, skills, reference.yaml). */
function itemFiles(config: CrewConfig): Files {
  const out: Files = {};
  for (const [kind, path] of Object.entries(COLLECTIONS) as [Kind, string][]) {
    const info = KINDS.find((k) => k.kind === kind)!;
    const list = (config[kind] as Record<string, unknown>[]).map((i) => omitDefaults(info.schema as z.ZodObject, i));
    if (!list.length && kind === "sources") continue;
    out[path] = `# ${HEADER[kind]}\n${toYaml({ [kind]: list })}`;
  }
  for (const c of config.crews) {
    const agents = c.agents.map((k) => config.agents.find((a) => a.crew === c.key && a.key === k)).filter((a) => a !== undefined);
    const tasks = c.tasks.map((k) => config.tasks.find((t) => t.crew === c.key && t.key === k)).filter((t) => t !== undefined);
    const crew = omitDefaults(crewSchema, drop(c, "agents", "tasks", "code"));
    const agentList = agents.map((a) => omitDefaults(agentEntry, { ...drop(a, "crew", "backstory"), backstory: a.backstory }));
    const taskList = tasks.map((t) => omitDefaults(taskEntry, { ...drop(t, "crew", "instructions"), instructions: t.instructions }));
    out[pathOf("crews", c)] = crewHeader(c) + toYaml({ ...crew, agents: agentList, tasks: taskList, ...(c.code ? { code: c.code } : {}) });
  }
  const builtin = config.flows.filter((f) => f.definition === "code");
  for (const f of config.flows.filter((x) => x.definition !== "code")) out[pathOf("flows", f)] = flowHeader(f) + toYaml(omitDefaults(flowSchema, drop(f, "runtime")));
  if (builtin.length) out[BUILTIN_FLOWS] = `# ${BUILTIN_HEADER}\n${toYaml({ flows: builtin.map((f) => omitDefaults(builtinFlowSchema, pick(f, Object.keys(builtinFlowSchema.shape)))) })}`;
  for (const s of config.skills) out[pathOf("skills", s)] = markdown(omitDefaults(skillSchema, drop(s, "instructions")), s.instructions);
  const refFlows = builtin
    .map((f) => omitDefaults(referenceFlowSchema, { key: f.key, start: f.start, crews: f.crews, ...(f.runtime ?? {}) }))
    .filter((f) => Object.keys(f).length > 1);
  if (config.tools.length || config.guardrails.length || refFlows.length) out[REFERENCE] = `# ${REFERENCE_HEADER}\n${toYaml(omitDefaults(referenceSchema, { tools: config.tools, guardrails: config.guardrails, flows: refFlows }))}`;
  return out;
}

function readme(config: CrewConfig, meta: ManifestMeta, items: Files): string {
  const n = (k: Kind) => (config[k] as unknown[]).length;
  const has = (p: string | RegExp) => Object.keys(items).some((x) => (typeof p === "string" ? x === p : p.test(x)));
  const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
  const rows: string[] = [];
  const row = (file: string, what: string, count: string, how: string) => rows.push(`| \`${file}\` | ${what} | ${count} | ${how} |`);
  if (has(CREW_FILE)) row("crews/<key>.yaml", "Crews, each with its agents and tasks", `${plural(n("crews"), "crew")}, ${plural(n("agents"), "agent")}, ${plural(n("tasks"), "task")}`, "imported");
  if (has(FLOW_FILE)) row("flows/<key>.yaml", "Flows defined here (step flows, content flows)", String(config.flows.filter((f) => f.definition !== "code").length), "imported");
  if (has(BUILTIN_FLOWS)) row(BUILTIN_FLOWS, "Flows defined in code: name, description, categories, tags, switch", String(config.flows.filter((f) => f.definition === "code").length), "imported");
  if (has(SKILL_FILE)) row("skills/<name>.md", "Skills", String(n("skills")), "imported");
  for (const [kind, path] of Object.entries(COLLECTIONS) as [Kind, string][]) if (has(path)) row(path, KINDS.find((k) => k.kind === kind)!.label, String(n(kind)), "imported");
  if (has(REFERENCE)) row(REFERENCE, "Tools, prompt guardrails, how code flows start and what they take", `${plural(n("tools"), "tool")}, ${plural(n("guardrails"), "guardrail")}`, "read-only");
  row("schemas/", "JSON Schema of every file", "", "generated");
  row("manifest.json", "Format, source, checksum, counts, what is not covered", "", "generated");
  const code = config.crews.filter((c) => c.definition === "code").map((c) => c.key);
  return [
    "# CrewAI configuration",
    "",
    `The CrewAI setup of ${meta.source} as files: every crew with its agents and tasks, every flow, skill, schedule and`,
    "content source, and, read-only, the tools and prompt guardrails they run with. This folder is the source the site's",
    "configuration is restored from after a deployment, and every change to it is a reviewed commit.",
    "",
    "Written by the CMS (AI & automation → Configuration → Export, or Write to repository). Edit the files here or in the admin's",
    "repository editor; the CMS rewrites `manifest.json`, this README and `schemas/` on its next write.",
    "",
    "| File | What | Items | On import |",
    "|---|---|---|---|",
    ...rows,
    "",
    "## Editing",
    "",
    "- **A crew is one file**: the crew's fields, then `agents` (role, goal, tools, limits, and the backstory as block text)",
    "  and `tasks` in the order they run (agent, expected output, and the instructions with their `{placeholders}`).",
    "- **Skills** are Markdown: the front matter holds the fields, the body the instructions.",
    "- **A value left out is its default** (`schemas/` has every default): no model means the crew's default model, no",
    "  `enabled` means switched on, and so on.",
    `- **Crews defined in code** (${code.length ? code.map((c) => `\`${c}\``).join(", ") : "none"}) keep their structure in the SEO agent's code: change their`,
    "  agents' role, goal, backstory, model, limits and tools (from the crew's `code.allowed_tools`) and their tasks'",
    "  instructions and editable expected outputs. An import saves the difference from the code as a new crew version. Adding",
    "  or removing one of their agents or tasks is refused: duplicate the crew in the admin to change its structure.",
    "- **Flows defined in code** are entries of `builtin-flows.yaml`; only their name, description, categories, tags and",
    "  switch change. Crews and flows made here or in the admin (`definition: spec`) are complete and can be added, changed",
    "  and removed.",
    "- **Removing a file** removes nothing on the site, unless the import is run with removal switched on",
    "  (it never removes what is defined in code or shipped with the CMS).",
    "- **No secrets**: keys and tokens never belong here; an export redacts anything that looks like a credential and says so.",
    "",
    "## Checks",
    "",
    "`schemas/` has the JSON Schema of every file kind. Every import checks the files' schemas, that every reference",
    "resolves (a crew's agents and tasks, a flow's crews, a schedule's flow, a skill's agents, categories and sources), that",
    "no id is used twice, and then asks the SEO agent to check every crew and flow it would save. An import is a plan first",
    "(added, changed, unchanged, in conflict, removed), applied in one transaction, and verified afterwards.",
    "",
    `Format ${BUNDLE_FORMAT} (\`${BUNDLE_KIND}\`). The CMS also imports format 2 (a folder per collection, a file per agent and task)`,
    "and the one-file export of earlier versions (`moks-crewai-config`).",
    "",
  ].join("\n");
}

/** JSON Schema of every file kind of format 3 (front matter for skills). */
export function jsonSchemas(): Files {
  const id = (name: string) => `https://moks.dev/schemas/crewconfig/${BUNDLE_FORMAT}/${name}.schema.json`;
  const doc = (name: string, schema: z.ZodType, description: string) => JSON.stringify({ $id: id(name), title: name, description, ...(z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as object) }, null, 2) + "\n";
  const list = (kind: string, item: z.ZodType) => z.object({ [kind]: z.array(item) }).strict();
  return {
    "schemas/manifest.schema.json": doc("manifest", manifestSchema, "manifest.json"),
    "schemas/crew.schema.json": doc("crew", crewFileSchema, "crews/<key>.yaml: the crew with its agents and tasks"),
    "schemas/flow.schema.json": doc("flow", flowFileSchema, "flows/<key>.yaml: a step flow or content flow"),
    "schemas/builtin-flows.schema.json": doc("builtin-flows", list("flows", builtinFlowSchema), BUILTIN_FLOWS),
    "schemas/skill.schema.json": doc("skill", skillSchema.omit({ instructions: true }), "Front matter of skills/<name>.md; the body is the instructions."),
    "schemas/categories.schema.json": doc("categories", list("categories", categorySchema), COLLECTIONS.categories!),
    "schemas/schedules.schema.json": doc("schedules", list("schedules", scheduleSchema), COLLECTIONS.schedules!),
    "schemas/sources.schema.json": doc("sources", list("sources", sourceSchema), COLLECTIONS.sources!),
    "schemas/reference.schema.json": doc("reference", referenceSchema, REFERENCE),
  };
}

const sortFiles = (f: Files): Files => Object.fromEntries(Object.keys(f).sort().map((k) => [k, f[k]!]));

/** Every file of the bundle (format 3): the items, the schemas, README.md and manifest.json. */
export function toFiles(config: CrewConfig, meta: ManifestMeta): Files {
  const items = itemFiles(config);
  return sortFiles({ ...items, ...jsonSchemas(), "README.md": readme(config, meta, items), "manifest.json": JSON.stringify(manifestOf(config, meta), null, 2) + "\n" });
}

// --- reading ------------------------------------------------------------------------------------------------------------

const SAFE_PATH = /^(?!.*\.\.)(?!\/)[A-Za-z0-9_.\/-]{1,300}$/;

function yaml(text: string): unknown {
  return parseYaml(text, { schema: "core", merge: false, maxAliasCount: 100, uniqueKeys: true, prettyErrors: true, strict: true });
}

function frontMatter(text: string): { meta: unknown; body: string } {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(text);
  if (!m) throw new Error("starts with front matter between --- lines");
  return { meta: yaml(m[1]!) ?? {}, body: m[2]!.replace(/^\s*\n/, "").trimEnd() };
}

const zodIssues = (path: string, e: z.ZodError, prefix = ""): Issue[] => e.issues.slice(0, 20).map((i) => ({ path, severity: "error" as const, message: `${prefix}${i.path.map(String).join(".") || "file"}: ${i.message}` }));
const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

export type Parsed = { config: CrewConfig; manifest: Manifest | null; issues: Issue[]; paths: Map<string, string>; format: 2 | 3 };

/** The layout a folder is in: its manifest's format, or, without one, 2 when it has a path only format 2 has. */
export function bundleFormat(files: Files): 2 | 3 {
  const raw = files["manifest.json"];
  if (raw) {
    try {
      const f = (JSON.parse(raw) as { format?: unknown }).format;
      if (typeof f === "number") return f >= 3 ? 3 : 2;
    } catch {
      /* decided by the paths */
    }
  }
  return Object.keys(files).some(V2_ONLY) ? 2 : 3;
}

type Reader = {
  config: CrewConfig;
  issues: Issue[];
  paths: Map<string, string>;
  /** Check one item; on success, the parsed item (not added yet). */
  check: (kind: Kind, path: string, raw: unknown, prefix?: string) => unknown | null;
  /** Add checked items; an id used twice is an error. */
  add: (kind: Kind, path: string, item: unknown, prefix?: string) => void;
};

function reader(): Reader {
  const config = emptyConfig();
  const issues: Issue[] = [];
  const paths = new Map<string, string>();
  const check = (kind: Kind, path: string, raw: unknown, prefix = "") => {
    const r = KINDS.find((k) => k.kind === kind)!.schema.safeParse(raw);
    if (r.success) return r.data;
    issues.push(...zodIssues(path, r.error, prefix));
    return null;
  };
  const add = (kind: Kind, path: string, item: unknown, prefix = "") => {
    const info = KINDS.find((k) => k.kind === kind)!;
    const id = idOf(kind, item);
    const k = ref(kind, id);
    if (paths.has(k)) return void issues.push({ path, severity: "error", message: `${prefix}${info.one} ${id} is also defined in ${paths.get(k)}` });
    paths.set(k, path);
    (config[kind] as unknown[]).push(item);
  };
  return { config, issues, paths, check, add };
}

/** A collection file: an object with one list. */
function collection(r: Reader, kind: Kind, path: string, text: string) {
  const doc = yaml(text);
  if (!isObject(doc)) throw new Error(`holds an object with a "${kind}" list`);
  const extra = Object.keys(doc).filter((k) => k !== kind);
  if (extra.length) r.issues.push({ path, severity: "error", message: `Unknown top-level ${extra.length === 1 ? "key" : "keys"}: ${extra.join(", ")} (only ${kind}).` });
  const list = doc[kind] ?? [];
  if (!Array.isArray(list)) throw new Error(`"${kind}" is a list`);
  list.forEach((item, i) => {
    const ok = r.check(kind, path, item, `${kind}[${i}].`);
    if (ok) r.add(kind, path, ok, `${kind}[${i}].`);
  });
}

type V3State = { builtin: { path: string; entry: Record<string, unknown>; prefix: string }[]; refFlows: Map<string, Record<string, unknown>> };

/** One crew file: the crew, its agents and its tasks, all or nothing. */
function crewFile(r: Reader, path: string, key: string, text: string) {
  const doc = yaml(text);
  if (!isObject(doc)) throw new Error("holds a YAML object");
  const { agents, tasks, ...crew } = doc;
  const lists = { agents, tasks } as Record<string, unknown>;
  for (const [name, list] of Object.entries(lists)) {
    if (!Array.isArray(list) || !list.every(isObject)) {
      const where = name === "agents" ? `agents/${key}/<agent>.md` : `tasks/${key}/<task>.md`;
      r.issues.push({ path, severity: "error", message: `${name} is a list of ${name} with their fields (key, …), written in this file; format 2 kept them in ${where}.` });
      return;
    }
  }
  const before = r.issues.length;
  const agentList = agents as Record<string, unknown>[];
  const taskList = tasks as Record<string, unknown>[];
  const c = r.check("crews", path, { ...crew, agents: agentList.map((a) => a.key), tasks: taskList.map((t) => t.key) });
  if (c && (c as { key: string }).key !== key) r.issues.push({ path, severity: "error", message: `key ${(c as { key: string }).key} differs from the file's name (${key}): rename the file or fix the field.` });
  const parts = (kind: "agents" | "tasks", list: Record<string, unknown>[]) =>
    list.map((x, i) => {
      if ("crew" in x && x.crew !== key) r.issues.push({ path, severity: "error", message: `${kind}[${i}].crew: ${String(x.crew)} is not this crew (${key}); leave crew out.` });
      return r.check(kind, path, { ...x, crew: key }, `${kind}[${i}].`);
    });
  const a = parts("agents", agentList);
  const t = parts("tasks", taskList);
  if (r.issues.length > before || !c) return;
  r.add("crews", path, c);
  a.forEach((x, i) => r.add("agents", path, x, `agents[${i}].`));
  t.forEach((x, i) => r.add("tasks", path, x, `tasks[${i}].`));
}

function readV3(r: Reader, st: V3State, path: string, text: string) {
  const coll = Object.entries(COLLECTIONS).find(([, p]) => p === path)?.[0] as Kind | undefined;
  if (coll) return collection(r, coll, path, text);
  if (path === BUILTIN_FLOWS || path === REFERENCE) {
    const doc = yaml(text);
    if (!isObject(doc)) throw new Error("holds a YAML object");
    if (path === BUILTIN_FLOWS) {
      const extra = Object.keys(doc).filter((k) => k !== "flows");
      if (extra.length) r.issues.push({ path, severity: "error", message: `Unknown top-level keys: ${extra.join(", ")} (only flows).` });
      if (!Array.isArray(doc.flows ?? [])) throw new Error(`"flows" is a list`);
      ((doc.flows ?? []) as unknown[]).forEach((e, i) => {
        const p = builtinFlowSchema.safeParse(e);
        if (!p.success) return void r.issues.push(...zodIssues(path, p.error, `flows[${i}].`));
        st.builtin.push({ path, entry: p.data as Record<string, unknown>, prefix: `flows[${i}].` });
      });
      return;
    }
    const p = referenceSchema.safeParse(doc);
    if (!p.success) return void r.issues.push(...zodIssues(path, p.error));
    p.data.tools.forEach((x, i) => r.add("tools", path, x, `tools[${i}].`));
    p.data.guardrails.forEach((x, i) => r.add("guardrails", path, x, `guardrails[${i}].`));
    for (const f of p.data.flows) st.refFlows.set(f.key, f as Record<string, unknown>);
    return;
  }
  const crew = path.match(CREW_FILE);
  if (crew) return crewFile(r, path, crew[1]!, text);
  const flow = path.match(FLOW_FILE);
  if (flow) {
    const doc = yaml(text);
    if (!isObject(doc)) throw new Error("holds a YAML object");
    if (doc.definition === "code") return void r.issues.push({ path, severity: "error", message: `A flow defined in code is an entry of ${BUILTIN_FLOWS} (format 2 kept it in flows/).` });
    const f = r.check("flows", path, { key: flow[1], ...doc });
    if (!f) return;
    if ((f as { key: string }).key !== flow[1]) return void r.issues.push({ path, severity: "error", message: `key ${(f as { key: string }).key} differs from the file's name (${flow[1]}): rename the file or fix the field.` });
    return r.add("flows", path, f);
  }
  const skill = path.match(SKILL_FILE);
  if (skill) {
    const { meta, body } = frontMatter(text);
    if (!isObject(meta)) throw new Error("front matter is a YAML object");
    const s = r.check("skills", path, { name: skill[1], ...meta, instructions: body });
    if (!s) return;
    if ((s as { name: string }).name !== skill[1]) return void r.issues.push({ path, severity: "error", message: `name ${(s as { name: string }).name} differs from the file's name (${skill[1]}): rename the file or fix the field.` });
    return r.add("skills", path, s);
  }
  const moved = newPlaceOf(path);
  if (moved) return void r.issues.push({ path, severity: "error", message: `Format 2 layout: in format ${BUNDLE_FORMAT} this goes in ${moved}.` });
  r.issues.push({ path, severity: "warning", message: "Not part of the bundle layout: ignored." });
}

/** Code flows from builtin-flows.yaml, with what reference.yaml says about each. */
function finishV3(r: Reader, st: V3State) {
  for (const { path, entry, prefix } of st.builtin) {
    const rf = st.refFlows.get(String(entry.key)) ?? {};
    const runtime = Object.fromEntries(RUNTIME_KEYS.filter((k) => rf[k] !== undefined).map((k) => [k, rf[k]]));
    const f = r.check("flows", path, { ...entry, definition: "code", flow_name: entry.key, start: rf.start, crews: rf.crews, ...(Object.keys(runtime).length ? { runtime } : {}) }, prefix);
    if (f) r.add("flows", path, f, prefix);
  }
  const known = new Set(st.builtin.map((b) => String(b.entry.key)));
  for (const k of st.refFlows.keys()) if (!known.has(k)) r.issues.push({ path: REFERENCE, severity: "warning", message: `flows: ${k} is not in ${BUILTIN_FLOWS}: ignored.` });
}

/** Format 2: a folder per collection, a file per crew, agent, task, flow and skill (read only). */
function readV2(r: Reader, path: string, text: string) {
  const coll = V2_BY_COLLECTION.get(path);
  if (coll) return collection(r, coll, path, text);
  const pattern = V2_PATTERNS.find((p) => p.re.test(path));
  if (!pattern) return void r.issues.push({ path, severity: "warning", message: "Not part of the bundle layout: ignored." });
  const ids = pattern.ids(path.match(pattern.re)!);
  let raw: Record<string, unknown>;
  if (path.endsWith(".md")) {
    const { meta, body } = frontMatter(text);
    if (!isObject(meta)) throw new Error("front matter is a YAML object");
    raw = { ...ids, ...meta, [pattern.kind === "agents" ? "backstory" : "instructions"]: body };
  } else {
    const doc = yaml(text);
    if (!isObject(doc)) throw new Error("holds a YAML object");
    raw = { ...ids, ...doc };
  }
  const mismatch = Object.entries(ids).filter(([k, v]) => raw[k] !== v);
  if (mismatch.length) return void r.issues.push({ path, severity: "error", message: `${mismatch.map(([k]) => `${k} ${String(raw[k])}`).join(", ")} differs from the file's name (${Object.values(ids).join("/")}): rename the file or fix the field.` });
  const item = r.check(pattern.kind, path, raw);
  if (item) r.add(pattern.kind, path, item);
}

/**
 * Files → configuration, format 3 or 2. Every problem is an issue with its file; a file with an error contributes nothing
 * (so the import refuses rather than applying half a crew). `paths` maps "kind:id" to the file it came from.
 */
export function fromFiles(files: Files): Parsed {
  const r = reader();
  const format = bundleFormat(files);
  const st: V3State = { builtin: [], refFlows: new Map() };
  const entries = Object.entries(files);
  if (entries.length > LIMITS.files) r.issues.push({ path: "", severity: "error", message: `At most ${LIMITS.files} files (this bundle has ${entries.length}).` });
  const total = entries.reduce((n, [, t]) => n + Buffer.byteLength(t), 0);
  if (total > LIMITS.totalBytes) r.issues.push({ path: "", severity: "error", message: `At most ${LIMITS.totalBytes / 1024 / 1024} MB of files (this bundle has ${(total / 1024 / 1024).toFixed(1)} MB).` });
  let manifest: Manifest | null = null;
  for (const [path, text] of entries.sort(([a], [b]) => a.localeCompare(b))) {
    if (!SAFE_PATH.test(path)) {
      r.issues.push({ path, severity: "error", message: "Not a safe relative path (letters, digits, . _ - / only, no ..)." });
      continue;
    }
    if (Buffer.byteLength(text) > LIMITS.fileBytes) {
      r.issues.push({ path, severity: "error", message: `Larger than ${LIMITS.fileBytes / 1024} KB.` });
      continue;
    }
    try {
      if (path === "manifest.json") {
        const m = manifestSchema.safeParse(JSON.parse(text));
        if (m.success) manifest = m.data;
        else r.issues.push(...zodIssues(path, m.error));
        continue;
      }
      if (/(^|\/)README\.md$/.test(path) || /^schemas\/[a-z-]+\.schema\.json$/.test(path)) continue;
      if (format === 3) readV3(r, st, path, text);
      else readV2(r, path, text);
    } catch (e) {
      r.issues.push({ path, severity: "error", message: `Cannot read it: ${String((e as Error).message ?? e).split("\n")[0]!.slice(0, 300)}` });
    }
  }
  if (format === 3) finishV3(r, st);
  return { config: r.config, manifest, issues: r.issues, paths: r.paths, format };
}

/**
 * The manifest against the files: a format this CMS reads, and, in a format 2 manifest that lists them, checksums that
 * match (a stale one is a warning: someone edited a file by hand). Format 3 lists no files: drift is the database's
 * baseline, and a repository save checks each file's blob.
 */
export function verifyManifest(files: Files, parsed: Parsed): Issue[] {
  const m = parsed.manifest;
  if (!m) return [{ path: "manifest.json", severity: "warning", message: "No manifest.json: the files are imported as they are (an export writes one)." }];
  const out: Issue[] = [];
  if (m.format > BUNDLE_FORMAT) out.push({ path: "manifest.json", severity: "error", message: `Bundle format ${m.format} is newer than this CMS reads (${BUNDLE_FORMAT}): update the CMS first.` });
  if (!m.files) return out;
  const listed = new Map(m.files.map((f) => [f.path, f.sha256]));
  const stale = Object.keys(files).filter((p) => p !== "manifest.json" && listed.has(p) && listed.get(p) !== sha256(files[p]!));
  const unlisted = Object.keys(files).filter((p) => p !== "manifest.json" && kindOfPath(p) && !listed.has(p));
  const missing = [...listed.keys()].filter((p) => kindOfPath(p) && !(p in files));
  if (stale.length) out.push({ path: "manifest.json", severity: "warning", message: `Changed since the manifest was written: ${stale.slice(0, 10).join(", ")}${stale.length > 10 ? ` and ${stale.length - 10} more` : ""}.` });
  if (unlisted.length) out.push({ path: "manifest.json", severity: "warning", message: `Not in the manifest (added since): ${unlisted.slice(0, 10).join(", ")}.` });
  if (missing.length) out.push({ path: "manifest.json", severity: "warning", message: `In the manifest but not in the files (removed since): ${missing.slice(0, 10).join(", ")}. A removed file removes nothing unless the import removes.` });
  return out;
}

/**
 * The folder after a person's edit, with the generated parts (manifest, README, schemas) rewritten. A format 3 folder
 * keeps every file as it is (a person's formatting and comments). A format 2 folder is converted to format 3 as a whole
 * (its configuration exactly, in the new layout; the old files go), so the folder is never half one format.
 */
export function rewriteManifest(files: Files, meta: Omit<ManifestMeta, "unsupported"> & { unsupported?: ManifestMeta["unsupported"] }): Files {
  const parsed = fromFiles(files);
  const regenerated = toFiles(parsed.config, { ...meta, unsupported: meta.unsupported ?? parsed.manifest?.unsupported ?? [] });
  if (parsed.format === 2) {
    const kept = Object.fromEntries(Object.entries(files).filter(([p]) => !kindOfPath(p) && !p.startsWith("schemas/") && p !== "manifest.json" && !/(^|\/)README\.md$/.test(p)));
    return sortFiles({ ...kept, ...regenerated });
  }
  const out: Files = { ...files };
  for (const p of Object.keys(regenerated)) if (p === "README.md" || p === "manifest.json" || p.startsWith("schemas/")) out[p] = regenerated[p]!;
  for (const p of Object.keys(out)) if (p.startsWith("schemas/") && !(p in regenerated)) delete out[p];
  return sortFiles(out);
}
