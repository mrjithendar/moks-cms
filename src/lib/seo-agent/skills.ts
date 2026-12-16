import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "../audit";
import type { Actor } from "../posts";

/**
 * Agent skills (D-96, docs/seo/CREWS.md "Skills"): writing and checking guidance the SEO agent's crews put into an
 * agent's system prompt as CrewAI Agent Skills.
 *
 * - The default skills below ship with the site (`builtin`); ensureDefaultSkills() inserts any that are missing, so a
 *   new default appears after a deploy without a migration. Admins can edit, disable and reset a default, but not
 *   delete it (it would come back on the next deploy).
 * - Admins add their own on Automation & AI → Skills (`builtin = false`); those can be deleted.
 * - Each skill names the crew agents it is for (`agents`) and, optionally, when it applies (`tags`). A run's tags come
 *   from the ML and Search Console signals it already carries (the brief's intent and source, the recommendation
 *   categories…); a skill with no tags applies to every run of its agents, one with tags
 *   when the run has any one of them. The seo-agent does the matching (app/crews/skills.py); this file serves the
 *   enabled skills on the callback API (GET /internal/seo-agent/skills).
 *
 * Skills are instructions, not data: only admins can write them, and the agent places them in the system prompt.
 */

export const CREWS = {
  editorial: "Editorial crew (retired in D-197; its skills go to the agents that do each job now: Editorial Researcher, Content Writer (D-284), Editorial Quality Reviewer and SEO Strategist (D-287))",
  optimization: "Optimization crew (existing articles)",
  promotion: "Promotion crew (posts and article ideas)",
  report: "Report crew (weekly and monthly briefing)",
  news: "News desk crew (retired in D-365: nothing runs its agents; its skills stay so stored ones remain valid, and its retired default skills can be deleted)",
} as const;
export type CrewId = keyof typeof CREWS;

/** Every crew agent a skill can be given to. Pinned to the agents in seo-agent/app (tests/test_skills.py). */
export const CREW_AGENTS: { key: string; crew: CrewId; label: string }[] = [
  { key: "editorial.researcher", crew: "editorial", label: "Researcher" },
  { key: "editorial.writer", crew: "editorial", label: "Technical writer" },
  { key: "editorial.reviewer", crew: "editorial", label: "Technical reviewer" },
  { key: "editorial.seo_editor", crew: "editorial", label: "SEO editor" },
  { key: "optimization.analyst", crew: "optimization", label: "SEO analyst" },
  { key: "optimization.editor", crew: "optimization", label: "Editor" },
  { key: "optimization.reviewer", crew: "optimization", label: "Technical reviewer" },
  { key: "promotion.copywriter", crew: "promotion", label: "Promotion copywriter" },
  { key: "promotion.strategist", crew: "promotion", label: "Content strategist" },
  { key: "report.analyst", crew: "report", label: "SEO report writer" },
  { key: "report.site_analyst", crew: "report", label: "Site operations analyst" },
  { key: "news.researcher", crew: "news", label: "News researcher" },
  { key: "news.analyst", crew: "news", label: "Analyst" },
  { key: "news.writer", crew: "news", label: "News writer" },
  { key: "news.fact_checker", crew: "news", label: "Fact-checker" },
  { key: "news.seo_editor", crew: "news", label: "SEO editor" },
  { key: "news.art_director", crew: "news", label: "Art director" },
];

/** The tags a run can carry, for the Skills page's help and for validation. `<value>` parts are open-ended. */
export const SKILL_TAGS: { tag: string; crew: CrewId; meaning: string }[] = [
  { tag: "intent:<how-to|explainer|comparison|troubleshooting|reference>", crew: "editorial", meaning: "The brief's search intent: from the editorial idea, or from the ML intent model for the item's queries." },
  { tag: "intent:<informational|commercial|navigational>", crew: "editorial", meaning: "Intent labels of the ML intent model, when it set the brief's intent." },
  { tag: "source:<ml|analytics|x|news|discovery|manual|git|ai|ask|promotion|measured|editorial>", crew: "editorial", meaning: "Where the calendar item came from, as the Calendar shows it (ai covers Ask the Blog and the Promotion crew, which also send ask or promotion)." },
  { tag: "queries:many", crew: "editorial", meaning: "The brief has three or more supporting Search Console queries." },
  { tag: "revise", crew: "editorial", meaning: "Improve or Regenerate: the run has a person's feedback and revises the item's draft." },
  { tag: "category:<low_ctr|striking_distance|content_decay|content_gap|internal_links|outdated_tech|quality|cornerstone_stale|content_update>", crew: "optimization", meaning: "The categories of the recommendations being implemented." },
  { tag: "report:<weekly|monthly>", crew: "report", meaning: "The report's period." },
];
const TAG_RE = /^(?:(?:intent|source|queries|category|topic|mode|report):[a-z0-9][a-z0-9_.-]{0,60}|cve|release|revise)$/;
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const AGENT_KEYS = new Set(CREW_AGENTS.map((a) => a.key));
/** Crews defined in code. Their agents are listed above; the visual crew's are not yet (none can be given a skill). */
const CODE_CREW_IDS = new Set<string>([...Object.keys(CREWS), "visual"]);
const SPEC_REF = /^([a-z][a-z0-9_]{1,39})\.(\*|[a-z][a-z0-9_]{1,39})$/;
/**
 * An agent of a crew made in the admin or in crewconfig (a spec crew): `<key>.<agent>` or `<key>.*`, by the crew's key, as
 * the SEO agent matches them (app/crews/custom.py). Whether that crew and agent exist is checked against the catalogue
 * when a skill is saved (checkSpecAgents) and against the bundle and the site when a configuration is imported.
 */
export function isSpecAgentRef(a: string): boolean {
  const m = SPEC_REF.exec(a);
  return !!m && !CODE_CREW_IDS.has(m[1]!);
}
const isAgentRef = (a: string) => AGENT_KEYS.has(a) || (a.endsWith(".*") && a.slice(0, -2) in CREWS) || isSpecAgentRef(a);

export const LIMITS = { name: 64, description: 1024, instructions: 8000, agents: 20, tags: 20 } as const;

export type DefaultSkill = { name: string; description: string; agents: string[]; tags: string[]; instructions: string };

const lines = (...l: string[]) => l.join("\n");

/** The skills every site starts with. Changing one here changes it everywhere it was not edited (Reset brings it back). */
export const DEFAULT_SKILLS: DefaultSkill[] = [
  {
    name: "technical-research",
    description: "How to research a technical article: which sources to trust, what to record, and how to report gaps.",
    agents: ["editorial.researcher"],
    tags: [],
    instructions: lines(
      "Trust sources in this order: the project's official documentation for the current stable version, then its release notes and changelog, then its source repository (README, docs folder, maintainers' answers in issues). Blog posts and Q&A answers are leads to check, never the source.",
      "- Record the version each page documents. Where the docs have a version selector, use the current stable version and say which one.",
      "- Copy commands, flags, defaults, API versions and file paths exactly, each with the URL it came from.",
      "- Look for what changed recently: deprecations, renamed flags, removed APIs, new defaults. Readers get these wrong most often.",
      "- When two sources disagree, report both with their URLs and say which is newer.",
      "- For each outline section, note the failure an engineer is most likely to hit and what the docs say about it.",
      "- Say plainly when a section has no source. A reported gap is better than a guess.",
    ),
  },
  {
    name: "how-to-article",
    description: "Structure for step-by-step guides: prerequisites, one action per step with the expected output, verification and clean-up.",
    agents: ["editorial.writer"],
    tags: ["intent:how-to"],
    instructions: lines(
      "The reader wants to finish a task. Get them there with the fewest surprises.",
      "- Open with what they will have at the end and roughly how long it takes.",
      "- Prerequisites: the tools and the versions the steps were checked against, the access needed, and anything that costs money.",
      "- Steps: one action per step. Each gives the command or configuration, then the output or state to expect, so the reader knows it worked before moving on.",
      "- Name the values the reader must change (namespace, domain, region) the first time they appear, and keep the same example values throughout.",
      "- After the steps, a verification section that proves the whole setup works end to end.",
      "- Close with the most common failure for this setup and its fix, then how to undo or clean up.",
    ),
  },
  {
    name: "explainer-article",
    description: "Structure for concept explainers and reference pages: the problem first, the mechanism, one worked example, and the limits.",
    agents: ["editorial.writer"],
    tags: ["intent:explainer", "intent:reference"],
    instructions: lines(
      "The reader wants to understand something well enough to make a decision or debug it.",
      "- Start with the problem the concept solves, in one or two sentences, before any definition.",
      "- Explain the mechanism: what happens, in order, between the parts involved. A mermaid diagram helps when three or more parts interact.",
      "- Carry one concrete example (a real resource, request or configuration) through the whole article instead of switching examples per section.",
      "- Include the limits: the trade-offs, and the cases where a simpler option is better.",
      "- If there is a common misconception about the topic, correct it and say where it comes from.",
      "- Reference pages: tables for options, defaults and versions, every row from a source.",
    ),
  },
  {
    name: "troubleshooting-article",
    description: "Structure for error-and-fix articles: the exact symptom, how to diagnose, causes ranked by likelihood, fix and verify.",
    agents: ["editorial.writer"],
    tags: ["intent:troubleshooting"],
    instructions: lines(
      "The reader has a broken system and an error message, and skims for their exact symptom.",
      "- Put the exact error message or symptom in the opening and, where it fits, in a heading, as the reader would paste it into a search engine.",
      "- Diagnose first: the commands that show which cause applies, and what each output means.",
      "- List causes from most to least likely. For each: how to confirm it, the fix, and how to verify the fix worked.",
      "- Keep each fix self-contained, so a reader who jumps straight to it does not need the previous section.",
      "- Say which fixes are safe in production and which restart, delete or reset something.",
      "- End with prevention: the setting, check or alert that would have caught it.",
    ),
  },
  {
    name: "comparison-article",
    description: "Structure for X-versus-Y articles: fair criteria, an early comparison table, and when to choose each option.",
    agents: ["editorial.writer"],
    tags: ["intent:comparison", "intent:commercial"],
    instructions: lines(
      "The reader is choosing between options and wants a fair, specific answer.",
      "- Say in the opening which options and versions are compared, and for what kind of team or workload.",
      "- Use the criteria that decide the choice in practice (operational effort, cost model, ecosystem, limits, migration path), the same criteria for every option.",
      "- Put a comparison table early; explain after it the rows that need nuance.",
      "- Every claim about a product's capability or limit needs a source from the research. Leave out marketing claims nobody can verify.",
      "- End with when to choose each option. Do not name a single winner without saying for whom.",
      "- If the author used one of the options, say so and what they saw: that first-hand detail is the article's value.",
    ),
  },
  {
    name: "search-cluster-coverage",
    description: "When the brief comes from an ML query cluster: answer each question the searches show, in the readers' own words.",
    agents: ["editorial.writer", "editorial.seo_editor"],
    tags: ["source:ml", "queries:many"],
    instructions: lines(
      "The brief's supportingQueries are real Search Console searches that the query-clustering model grouped as one topic. They show what readers want to know.",
      "- Answer the first (most common) query in the opening two or three sentences.",
      "- Group the other queries by the question behind them. Each distinct question gets a section, or a clearly marked answer inside one.",
      "- Use the readers' wording in headings where it reads naturally; never repeat a query word for word just to include it.",
      "- A query that needs a different article (another intent or another product) is out of scope: leave it out rather than bolting on a section.",
      "- SEO editor: the title targets the cluster's main query, and the meta description promises only answers the article gives.",
    ),
  },
  {
    name: "reader-question-answer",
    description: "When readers asked the question on Ask the Blog: answer it directly first, then go deep.",
    agents: ["editorial.writer"],
    tags: ["source:ask"],
    instructions: lines(
      "This topic comes from questions readers asked the site's Ask the Blog assistant that no article answered.",
      "- Answer the question directly in the first paragraph, in plain words, before any background.",
      "- Then give the depth: the why, the steps or the trade-offs, with examples.",
      "- Cover the follow-up questions a reader would ask next; the brief's notes may list related questions.",
      "- Use the question's wording in the title or the first heading where it reads naturally.",
    ),
  },
  {
    name: "engagement-follow-up",
    description: "When the topic follows up an article readers engage with: build on it without repeating it.",
    agents: ["editorial.writer"],
    tags: ["source:analytics"],
    instructions: lines(
      "This topic was chosen because readers engage strongly with a related article on this site (Google Analytics).",
      "- Assume many readers arrive from that article: link to it once, early, for the background, and do not repeat its content.",
      "- Go one step further: the next task, the production version, or the scaling or failure case the first article left out.",
      "- Keep the same example setup and names where it makes sense, so the two articles read as a series.",
    ),
  },
  {
    name: "technical-fact-check",
    description: "Checklist for reviewing commands, versions, config and code in technical writing against the sources.",
    agents: ["editorial.reviewer", "optimization.reviewer"],
    tags: [],
    instructions: lines(
      "Check every item, not only the ones that look wrong.",
      "- Commands: the subcommand and every flag exist in the version the article targets; spelling and short or long forms match the docs.",
      "- Defaults and limits: ports, timeouts, sizes and quotas match the source for that version.",
      "- APIs and config: apiVersion, kind and field names are current and not deprecated; YAML nesting is valid; required fields are present.",
      "- Consistency: names, namespaces, file paths and versions are the same in every code block and in the prose.",
      "- Time-sensitive words (latest, new, recently, now supports) need a version or a date from a source, or they go.",
      "- Output shown as expected must be plausible for the command shown.",
      "- Anything you cannot verify is flagged with what is missing, never rewritten from memory.",
    ),
  },
  {
    name: "search-metadata",
    description: "Titles, meta descriptions, slugs and headings that match search intent without clickbait.",
    agents: ["editorial.seo_editor", "news.seo_editor"],
    tags: [],
    instructions: lines(
      "- Title: the main query, or its closest natural phrasing, near the start, plus the specific outcome or angle. No teasers, no capitals for emphasis, no year unless the content is tied to a version or a year.",
      "- Meta description: what the reader gets and one concrete detail from the article (a version, a command, a number). It must not promise anything the body does not deliver.",
      "- Slug: short, lowercase, the topic's key words only; no dates and no stop words.",
      "- Headings: descriptive, so the outline alone tells a reader what each section answers; questions where readers search in questions.",
      "- Internal links: only where the linked article is the natural next read, with an anchor that names what the reader will find there.",
    ),
  },
  {
    name: "search-diagnosis",
    description: "Reading Search Console evidence: which numbers point to which problem, and when not to conclude anything.",
    agents: ["optimization.analyst"],
    tags: [],
    instructions: lines(
      "- Low CTR at a good position (top 5) points at the title and meta description: they do not match the query, or richer results win the click.",
      "- Positions of about 8 to 20 with many impressions are striking distance: the page is relevant but thin or off-target for those queries.",
      "- Falling clicks with steady impressions: a CTR problem or a change in the results page. Falling impressions: lost rankings or lost demand; check the trend input before blaming the article.",
      "- Queries the page gets impressions for but never addresses are a content gap inside the article.",
      "- Draw no conclusion from fewer than about 100 impressions, or from one week against seasonal traffic.",
      "- Name the specific queries, positions and part of the article involved: the editor works from your statement.",
    ),
  },
  {
    name: "ctr-improvement",
    description: "Edits that raise click-through and close striking-distance gaps: title, meta description, opening and focused additions.",
    agents: ["optimization.editor"],
    tags: ["category:low_ctr", "category:striking_distance"],
    instructions: lines(
      "- Start with the title and meta description: match the wording of the queries with the most impressions, and state the concrete outcome.",
      "- Make sure the first paragraph answers the main query directly; it is the text search engines quote.",
      "- For question queries the article never answers, add a short, direct answer paragraph in the section where it belongs.",
      "- Rename a heading only when it hides what the section answers.",
      "- Never change the slug or URL, and leave sections that already perform well alone.",
    ),
  },
  {
    name: "content-refresh",
    description: "Refreshing a decaying, outdated or thin article: update versions and commands, fill gaps, keep what still works.",
    agents: ["optimization.editor"],
    tags: ["category:content_decay", "category:outdated_tech", "category:quality", "category:content_gap"],
    instructions: lines(
      "- Update what aged: versions, deprecated commands and flags, renamed APIs, changed defaults. Each update needs a source the reviewer can check.",
      "- Fill the gaps the evidence names: a missing answer or section for queries the page gets impressions for.",
      "- Keep the structure, the URL and every passage that is still correct; a refresh is not a rewrite.",
      "- Where behaviour differs between versions, say which version each instruction applies to.",
      "- Correct or remove claims that are no longer true instead of adding a note beside them.",
    ),
  },
  {
    name: "promotion-copy",
    description: "Channel norms for promotion posts: LinkedIn, Reddit, Hacker News, X, dev.to, Hashnode, Facebook and newsletters.",
    agents: ["promotion.copywriter"],
    tags: [],
    instructions: lines(
      "- LinkedIn: the concrete problem or result in the first line (all that shows before \"see more\"), short paragraphs, at most three relevant hashtags at the end.",
      "- Reddit: put the useful part in the post itself, written for that subreddit's readers; be open that you wrote the article; no marketing tone.",
      "- Hacker News: the article's own title or a plain description of it; no hype, no emoji, no exclamation marks.",
      "- X: one specific finding from the article plus the link.",
      "- dev.to and Hashnode: a short opening paragraph on who the article is for and what they will be able to do.",
      "- Facebook: conversational, one or two short paragraphs.",
      "- Newsletter: one paragraph on why this is worth the reader's time this week.",
      "- Everywhere: one idea per post, the author's own voice, and nothing the article does not say.",
    ),
  },
  {
    name: "topic-selection",
    description: "Choosing article topics from demand signals: search demand, active discussion, coverage gaps and first-hand fit.",
    agents: ["promotion.strategist"],
    tags: [],
    instructions: lines(
      "Rank candidate topics on four things, in this order:",
      "1. Demand: Search Console queries with impressions (several related queries beat one), or discussions with real replies.",
      "2. Gap: nothing published or planned covers it, or the existing article ranks beyond position 10 for it.",
      "3. Fit: it belongs to the site's subjects and audience, and the author can write it from first-hand work.",
      "4. Lasting value: a topic that stays true for a year beats news that fades in a week.",
      "- One idea per search intent: two ideas answering the same question are one idea.",
      "- Prefer a specific angle (rotating cert-manager certificates without downtime) to a broad subject (cert-manager).",
      "- Drop an idea that only one weak signal supports.",
    ),
  },
  {
    name: "seo-briefing",
    description: "Writing the weekly or monthly SEO briefing: the change that matters, its likely reason, and the next actions.",
    agents: ["report.analyst"],
    tags: [],
    instructions: lines(
      "- Lead with the most important change of the period, then the others in order of impact.",
      "- Separate signal from noise: a change on a small base, or within normal week-to-week variation, is described as such or left out.",
      "- Give a reason only when the facts support it (an article published, a recommendation implemented, a ranking change for a named query); otherwise say the cause is not clear from the data.",
      "- Next actions are concrete: which article, which change, and why now.",
      "- Plain words for a busy owner; explain any jargon in a few words.",
    ),
  },
  {
    name: "site-report-analysis",
    description: "Analysing a CrewAI console report: causes from evidence, specific fixes, and an action plan in order of impact.",
    agents: ["report.site_analyst"],
    tags: [],
    instructions: lines(
      "- Start from the findings: they are what the data shows. Explain them; do not add problems the data does not show.",
      "- A cause is confirmed only when a recorded error or a failed check says so; a pattern (failures at the same hour, after a deploy) is probable; anything else is to investigate, with the one check that would settle it.",
      "- Group findings with one cause into one root cause; a failing flow and its repeated error are one problem, not two.",
      "- Fixes name the flow, crew, agent, setting or page to change and what to change in it; steps are in the order to do them.",
      "- Cost advice names the expensive flow or agent and the pattern (repeated calls, cut-off answers, a large model for a classifying task) shown in the cost tables.",
      "- When a category has no data, say what to connect; never judge performance from missing data.",
      "- Order the action plan by impact: what is broken now first, then what loses traffic or money, then improvements.",
    ),
  },
];
const DEFAULT_BY_NAME = new Map(DEFAULT_SKILLS.map((s) => [s.name, s]));

// --- validation -------------------------------------------------------------------------------------------------------

const noSkillTags = (s: string) => !/<\/?\s*skill\b/i.test(s);
const fields = {
  description: z.string().trim().min(1).max(LIMITS.description),
  instructions: z.string().trim().min(1).max(LIMITS.instructions).refine(noSkillTags, "Instructions cannot contain <skill> tags."),
  agents: z
    .array(z.string().trim())
    .min(1, "Choose at least one agent.")
    .max(LIMITS.agents)
    .refine((a) => a.every(isAgentRef), "Unknown agent: use the agents listed on the page, or <crew>.* for all of a crew's agents (a crew made in the admin: <its key>.<agent>).")
    .transform((a) => [...new Set(a)]),
  tags: z
    .array(z.string().trim().toLowerCase())
    .max(LIMITS.tags)
    .refine((t) => t.every((x) => TAG_RE.test(x)), "Unknown tag: use the tags listed on the page (for example intent:troubleshooting or topic:kubernetes).")
    .transform((t) => [...new Set(t)]),
  enabled: z.boolean(),
};
export const skillCreateSchema = z.object({
  name: z.string().trim().toLowerCase().min(1).max(LIMITS.name).regex(NAME_RE, "Name: lowercase letters, digits and single hyphens (for example kubernetes-upgrades)."),
  ...fields,
  tags: fields.tags.default([]),
  enabled: fields.enabled.default(true),
});
export const skillUpdateSchema = z.object(fields).partial().strict();
export type SkillCreate = z.input<typeof skillCreateSchema>;
export type SkillUpdate = z.input<typeof skillUpdateSchema>;

export class SkillError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly issues: string[] = [],
  ) {
    super(message);
  }
}

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new SkillError("Invalid skill.", 400, r.error.issues.map((i) => `${i.path.map(String).join(".") || "skill"}: ${i.message}`).slice(0, 20));
  return r.data;
}

// --- storage ----------------------------------------------------------------------------------------------------------

/** A text[] literal for a parameter (drizzle's sql`` would spread an array into a list of parameters). */
const pgText = (a: string[]) => `{${a.map((x) => `"${x.replace(/(["\\])/g, "\\$1")}"`).join(",")}}`;
const arr = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.replace(/^\{|\}$/g, "").split(",").filter(Boolean).map((x) => x.replace(/^"|"$/g, "")) : []);
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

type Row = { id: string; name: string; description: string; instructions: string; agents: unknown; tags: unknown; enabled: boolean; builtin: boolean; version: number; created_at: unknown; updated_at: unknown; updated_by: string | null };
export type Skill = { id: string; name: string; description: string; instructions: string; agents: string[]; tags: string[]; enabled: boolean; builtin: boolean; version: number; updatedAt: string; updatedBy: string | null; /** A default whose text, agents or tags differ from the shipped default. */ edited: boolean; /** A default the site no longer ships (D-365): it can be deleted. */ retired: boolean };

function toSkill(r: Row): Skill {
  const agents = arr(r.agents);
  const tags = arr(r.tags);
  const d = r.builtin ? DEFAULT_BY_NAME.get(r.name) : undefined;
  const edited = !!d && (d.description !== r.description || d.instructions !== r.instructions || !sameList(d.agents, agents) || !sameList(d.tags, tags));
  return { id: r.id, name: r.name, description: r.description, instructions: r.instructions, agents, tags, enabled: !!r.enabled, builtin: !!r.builtin, version: Number(r.version), updatedAt: new Date(String(r.updated_at)).toISOString(), updatedBy: r.updated_by, edited, retired: !!r.builtin && !DEFAULT_BY_NAME.has(r.name) };
}

const COLS = sql.raw("id, name, description, instructions, agents, tags, enabled, builtin, version, created_at, updated_at, updated_by");

// --- version history (KAN-183, D-393) ---------------------------------------------------------------------------------

/** Why a version was written (seo_agent_skill_versions.change; 'backfill' is migration 0115's). */
export type SkillChange = "backfill" | "default" | "create" | "update" | "reset" | "rollback";

/**
 * A CTE that writes the version row of every skill row the CTE `u` returned, in the same statement as the change
 * itself, so a skill never has a content version without its history (statement-level atomicity, no transaction).
 * The sha256 is of the instructions, the same hash the SEO agent records per run for an admin skill
 * (crew_skill_executions.sha256, app/skill_registry/registry.py _admin_sha), so a run can be matched to its text.
 */
const versionOf = (change: SkillChange, rolledBackFrom: number | null = null) => sql`v as (
    insert into seo_agent_skill_versions (skill_id, name, version, description, instructions, agents, tags, sha256, change, rolled_back_from, created_by)
    select id, name, version, description, instructions, agents, tags, encode(sha256(convert_to(instructions, 'UTF8')), 'hex'), ${change}, ${rolledBackFrom}::integer, updated_by from u
  )`;

type Content = { description: string; instructions: string; agents: string[]; tags: string[]; enabled: boolean };

/**
 * Change a skill's row, optimistically: only while it is still at the version `cur` was read at, so two admins (or an
 * edit and a rollback) cannot overwrite each other unseen. A content change bumps the version and writes its version
 * row; the version being replaced is kept too when it has no row yet (a skill last changed before migration 0115 ran,
 * or by an older release during a rolling deploy).
 */
async function writeContent(d: Db, cur: Skill, next: Content, actor: Actor, version: { change: SkillChange; rolledBackFrom?: number } | null): Promise<Skill> {
  const bump = version ? 1 : 0;
  const keep = version
    ? sql`, k as (
        insert into seo_agent_skill_versions (skill_id, name, version, description, instructions, agents, tags, sha256, change, created_at, created_by)
        select id, name, version, description, instructions, agents, tags, encode(sha256(convert_to(instructions, 'UTF8')), 'hex'), 'backfill', updated_at, updated_by
        from seo_agent_skills where id = ${cur.id} and version = ${cur.version}
        on conflict (skill_id, version) do nothing
      ), ${versionOf(version.change, version.rolledBackFrom ?? null)}`
    : sql``;
  const [r] = rowsOf<Row>(
    await d.execute(sql`
      with u as (
        update seo_agent_skills set description = ${next.description}, instructions = ${next.instructions}, agents = ${pgText(next.agents)}::text[],
          tags = ${pgText(next.tags)}::text[], enabled = ${next.enabled}, version = version + ${bump}, updated_at = now(), updated_by = ${actor.label}
        where id = ${cur.id} and version = ${cur.version} returning ${COLS}
      )${keep}
      select ${COLS} from u`),
  );
  if (!r) throw new SkillError(`${cur.name} was changed by someone else meanwhile (it is no longer version ${cur.version}). Reload the page and try again.`, 409);
  return toSkill(r);
}

/** Insert the shipped defaults that are missing. A name an admin's own skill already uses is left to that skill. */
export async function ensureDefaultSkills(db?: Db): Promise<number> {
  const d = db ?? (await getDb());
  const have = new Set(rowsOf<{ name: string }>(await d.execute(sql`select name from seo_agent_skills`)).map((r) => r.name));
  let added = 0;
  for (const s of DEFAULT_SKILLS) {
    if (have.has(s.name)) continue;
    const r = await d.execute(sql`
      with u as (
        insert into seo_agent_skills (name, description, instructions, agents, tags, builtin, updated_by)
        values (${s.name}, ${s.description}, ${s.instructions}, ${pgText(s.agents)}::text[], ${pgText(s.tags)}::text[], true, 'system')
        on conflict (name) do nothing returning ${COLS}
      ), ${versionOf("default")}
      select id from u`);
    added += rowsOf(r).length;
  }
  return added;
}

export async function listSkills(db?: Db): Promise<Skill[]> {
  const d = db ?? (await getDb());
  await ensureDefaultSkills(d);
  return rowsOf<Row>(await d.execute(sql`select ${COLS} from seo_agent_skills order by builtin desc, name`)).map(toSkill);
}

async function getSkill(d: Db, id: string): Promise<Skill> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new SkillError("Skill not found.", 404);
  const [r] = rowsOf<Row>(await d.execute(sql`select ${COLS} from seo_agent_skills where id = ${id}`));
  if (!r) throw new SkillError("Skill not found.", 404);
  return toSkill(r);
}

/** The crews made in the admin or in crewconfig (spec crews, crewai_crews) and their agents, for the Skills page and its checks. */
export async function specCrewAgents(db?: Db): Promise<{ crew: string; label: string; agents: { key: string; label: string }[] }[]> {
  const d = db ?? (await getDb());
  try {
    const rows = rowsOf<{ key: string; label: string; spec: unknown }>(await d.execute(sql`select key, label, spec from crewai_crews where definition = 'spec' and deleted_at is null order by key`));
    return rows.map((r) => {
      const spec = (typeof r.spec === "string" ? JSON.parse(r.spec) : r.spec) as { agents?: { key?: unknown; role?: unknown }[] } | null;
      const agents = (spec?.agents ?? []).filter((a) => typeof a?.key === "string").map((a) => ({ key: `${r.key}.${String(a.key)}`, label: String(a.role ?? a.key) }));
      return { crew: r.key, label: r.label, agents };
    });
  } catch (e) {
    if (/crewai_crews/.test(String((e as Error)?.message ?? ""))) return []; // migration 0041 not applied yet
    throw e;
  }
}

/** A skill may name a spec crew's agents only when that crew (and agent) exists. */
async function checkSpecAgents(d: Db, agents: string[]): Promise<void> {
  const wanted = agents.filter(isSpecAgentRef);
  if (!wanted.length) return;
  const known = new Set((await specCrewAgents(d)).flatMap((c) => [`${c.crew}.*`, ...c.agents.map((a) => a.key)]));
  const unknown = wanted.filter((a) => !known.has(a));
  if (unknown.length) throw new SkillError("Invalid skill.", 400, [`agents: Unknown agent: ${unknown.join(", ")} (no crew made in the admin has it)`]);
}

export async function createSkill(actor: Actor, raw: unknown, db?: Db): Promise<Skill> {
  const d = db ?? (await getDb());
  const s = parse(skillCreateSchema, raw);
  await checkSpecAgents(d, s.agents);
  await ensureDefaultSkills(d);
  const rows = rowsOf<Row>(
    await d.execute(sql`
      with u as (
        insert into seo_agent_skills (name, description, instructions, agents, tags, enabled, builtin, updated_by)
        values (${s.name}, ${s.description}, ${s.instructions}, ${pgText(s.agents)}::text[], ${pgText(s.tags)}::text[], ${s.enabled}, false, ${actor.label})
        on conflict (name) do nothing returning ${COLS}
      ), ${versionOf("create")}
      select ${COLS} from u`),
  );
  if (!rows[0]) throw new SkillError(`A skill named ${s.name} already exists.`, 409);
  await audit(actor, "seo.skill.create", s.name, { agents: s.agents, tags: s.tags, enabled: s.enabled }, { db: d });
  return toSkill(rows[0]);
}

/** Edit any skill (a default too); the name never changes. A change of content bumps the version the agent logs. */
export async function updateSkill(actor: Actor, id: string, raw: unknown, db?: Db): Promise<Skill> {
  const d = db ?? (await getDb());
  const patch = parse(skillUpdateSchema, raw);
  if (patch.agents) await checkSpecAgents(d, patch.agents);
  const cur = await getSkill(d, id);
  const next = { description: patch.description ?? cur.description, instructions: patch.instructions ?? cur.instructions, agents: patch.agents ?? cur.agents, tags: patch.tags ?? cur.tags, enabled: patch.enabled ?? cur.enabled };
  const content = next.description !== cur.description || next.instructions !== cur.instructions || !sameList(next.agents, cur.agents) || !sameList(next.tags, cur.tags);
  if (!content && next.enabled === cur.enabled) return cur;
  const r = await writeContent(d, cur, { ...next, enabled: next.enabled }, actor, content ? { change: "update" } : null);
  const changed = [...(content ? ["content"] : []), ...(next.enabled !== cur.enabled ? [next.enabled ? "enabled" : "disabled"] : [])];
  await audit(actor, "seo.skill.update", cur.name, { changed, builtin: cur.builtin, ...(content ? { version: r.version } : {}) }, { db: d });
  return r;
}

/**
 * An admin's own skills can be deleted. A default would come back on the next deploy, so it is disabled instead, except
 * a retired default: one the site no longer ships (D-365: the News Desk crew's six), which does not come back.
 */
export async function deleteSkill(actor: Actor, id: string, db?: Db): Promise<void> {
  const d = db ?? (await getDb());
  const cur = await getSkill(d, id);
  if (cur.builtin && DEFAULT_BY_NAME.has(cur.name)) throw new SkillError("Default skills cannot be deleted. Disable it instead.", 409);
  await d.execute(sql`delete from seo_agent_skills where id = ${id}`);
  await audit(actor, "seo.skill.delete", cur.name, {}, { db: d });
}

/** Put a default back to the shipped text, agents and tags (enabled or not stays as it is). */
export async function resetSkill(actor: Actor, id: string, db?: Db): Promise<Skill> {
  const d = db ?? (await getDb());
  const cur = await getSkill(d, id);
  const def = cur.builtin ? DEFAULT_BY_NAME.get(cur.name) : undefined;
  if (!def) throw new SkillError("Only a default skill can be reset.", 409);
  if (!cur.edited) return cur;
  const r = await writeContent(d, cur, { description: def.description, instructions: def.instructions, agents: def.agents, tags: def.tags, enabled: cur.enabled }, actor, { change: "reset" });
  await audit(actor, "seo.skill.reset", cur.name, { version: r.version }, { db: d });
  return r;
}

/** GET /internal/seo-agent/skills: the enabled skills, for the crews to match against each run. */
export async function agentSkills(db?: Db) {
  const d = db ?? (await getDb());
  await ensureDefaultSkills(d);
  const rows = rowsOf<Row>(await d.execute(sql`select ${COLS} from seo_agent_skills where enabled order by builtin desc, name limit 200`)).map(toSkill);
  return { skills: rows.map((s) => ({ name: s.name, description: s.description, instructions: s.instructions, agents: s.agents, tags: s.tags, version: s.version, builtin: s.builtin })) };
}

// --- version history, rollback and preview (KAN-183, D-393) -----------------------------------------------------------

type VersionRow = { skill_id: string; name: string; version: number; description: string; instructions: string; agents: unknown; tags: unknown; sha256: string; change: SkillChange; rolled_back_from: number | null; created_at: unknown; created_by: string | null };
export type SkillVersion = { version: number; change: SkillChange; rolledBackFrom: number | null; createdAt: string; createdBy: string | null; sha256: string; description: string; instructions: string; agents: string[]; tags: string[]; /** The skill's content now. */ current: boolean };

const toVersion = (r: VersionRow, currentVersion: number): SkillVersion => ({
  version: Number(r.version),
  change: r.change,
  rolledBackFrom: r.rolled_back_from == null ? null : Number(r.rolled_back_from),
  createdAt: new Date(String(r.created_at)).toISOString(),
  createdBy: r.created_by,
  sha256: r.sha256,
  description: r.description,
  instructions: r.instructions,
  agents: arr(r.agents),
  tags: arr(r.tags),
  current: Number(r.version) === currentVersion,
});
const VCOLS = sql.raw("skill_id, name, version, description, instructions, agents, tags, sha256, change, rolled_back_from, created_at, created_by");

export const VERSION_PAGE = { default: 20, max: 50 } as const;

/**
 * A skill's stored versions, newest first, a page at a time (`before`: the oldest version of the previous page).
 * Versions written before migration 0115 were never stored: the first one listed may be later than 1.
 */
export async function listSkillVersions(id: string, q: { before?: number; limit?: number } = {}, db?: Db): Promise<{ skill: Skill; items: SkillVersion[]; next: number | null }> {
  const d = db ?? (await getDb());
  const skill = await getSkill(d, id);
  const limit = Math.min(Math.max(Math.trunc(q.limit ?? VERSION_PAGE.default), 1), VERSION_PAGE.max);
  const before = q.before !== undefined && Number.isInteger(q.before) && q.before > 0 ? q.before : null;
  const rows = rowsOf<VersionRow>(
    await d.execute(sql`select ${VCOLS} from seo_agent_skill_versions where skill_id = ${id} ${before === null ? sql`` : sql`and version < ${before}`}
      order by version desc limit ${limit + 1}`),
  );
  const items = rows.slice(0, limit).map((r) => toVersion(r, skill.version));
  return { skill, items, next: rows.length > limit ? items.at(-1)!.version : null };
}

async function getVersion(d: Db, id: string, version: number): Promise<VersionRow | undefined> {
  return rowsOf<VersionRow>(await d.execute(sql`select ${VCOLS} from seo_agent_skill_versions where skill_id = ${id} and version = ${version}`))[0];
}

export const skillRollbackSchema = z
  .object({
    version: z.number().int().min(1),
    /** The version the admin saw when choosing; a skill changed since is refused rather than overwritten unseen. */
    expectedVersion: z.number().int().min(1).optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

/**
 * Roll a skill back to one of its stored versions: the earlier description, instructions, agents and tags become a new
 * version (history only grows; enabled or disabled stays as it is). The SEO agent fetches the enabled skills at the
 * start of every crew run (GET /internal/seo-agent/skills), so a run already going on keeps the version it loaded and
 * records it (crew_skill_executions: name, version and sha256); the next run gets the rolled-back text.
 *
 * An earlier version is checked against today's rules before it is restored: an agent that no longer exists (a crew
 * made in the admin that was deleted, an agent removed from the code) or a tag no longer accepted refuses the rollback
 * with the reason, instead of serving a skill no agent can match. Rolling back to the content the skill has now is a
 * no-op (idempotent: a double click writes one version).
 */
export async function rollbackSkill(actor: Actor, id: string, raw: unknown, db?: Db): Promise<{ skill: Skill; changed: boolean; restored: number }> {
  const d = db ?? (await getDb());
  const b = parse(skillRollbackSchema, raw);
  const cur = await getSkill(d, id);
  if (b.expectedVersion !== undefined && b.expectedVersion !== cur.version) {
    throw new SkillError(`${cur.name} changed since you opened it: it is now version ${cur.version}. Reload the page and choose again.`, 409);
  }
  if (b.version >= cur.version) throw new SkillError(`Choose an earlier version than the current one (version ${cur.version}).`, 400);
  const target = await getVersion(d, id, b.version);
  if (!target) throw new SkillError(`Version ${b.version} of ${cur.name} is not stored (versions before the history began cannot be restored).`, 404);
  const content = { description: target.description, instructions: target.instructions, agents: arr(target.agents), tags: arr(target.tags) };
  const checked = skillUpdateSchema.safeParse(content);
  if (!checked.success) {
    throw new SkillError(`Version ${b.version} cannot be restored as it was. Edit the skill instead.`, 409, checked.error.issues.map((i) => `${i.path.map(String).join(".") || "skill"}: ${i.message}`).slice(0, 20));
  }
  try {
    await checkSpecAgents(d, content.agents);
  } catch (e) {
    if (e instanceof SkillError) throw new SkillError(`Version ${b.version} cannot be restored as it was. Edit the skill instead.`, 409, e.issues);
    throw e;
  }
  if (cur.description === content.description && cur.instructions === content.instructions && sameList(cur.agents, content.agents) && sameList(cur.tags, content.tags)) {
    return { skill: cur, changed: false, restored: b.version };
  }
  const r = await writeContent(d, cur, { ...content, enabled: cur.enabled }, actor, { change: "rollback", rolledBackFrom: b.version });
  await audit(actor, "seo.skill.rollback", cur.name, { from: cur.version, to: r.version, restored: b.version, sha256: target.sha256, ...(b.reason ? { reason: b.reason } : {}) }, { db: d });
  return { skill: r, changed: true, restored: b.version };
}

export const skillPreviewSchema = z
  .object({
    agent: z.string().trim().regex(/^[a-z][a-z0-9_]{0,39}\.[a-z][a-z0-9_]{0,39}$/, "an agent as <crew>.<agent>"),
    /** A stored version to preview instead of the current text (for example before rolling back to it). */
    version: z.number().int().min(1).optional(),
  })
  .strict();

/**
 * The admin skill (current or one stored version) as the SEO agent's registry would preview it for one agent: the
 * body sent to its preview (POST /skills/admin/preview, SkillRegistry.preview_admin). No model call.
 */
export async function skillPreviewInput(id: string, raw: unknown, db?: Db): Promise<{ agent: string; skill: { name: string; description: string; instructions: string; agents: string[]; tags: string[]; version: number; enabled: boolean } }> {
  const d = db ?? (await getDb());
  const b = parse(skillPreviewSchema, raw);
  const cur = await getSkill(d, id);
  if (b.version === undefined || b.version === cur.version) {
    return { agent: b.agent, skill: { name: cur.name, description: cur.description, instructions: cur.instructions, agents: cur.agents, tags: cur.tags, version: cur.version, enabled: cur.enabled } };
  }
  const v = await getVersion(d, id, b.version);
  if (!v) throw new SkillError(`Version ${b.version} of ${cur.name} is not stored.`, 404);
  return { agent: b.agent, skill: { name: cur.name, description: v.description, instructions: v.instructions, agents: arr(v.agents), tags: arr(v.tags), version: Number(v.version), enabled: cur.enabled } };
}
