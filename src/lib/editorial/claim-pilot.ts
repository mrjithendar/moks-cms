import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { runtimeEnv, type Env } from "../runtime-env";
import { log } from "../log";

/**
 * KAN-238: the claim verification pilot. Default off (CLAIM_VERIFICATION_PILOT, Settings → AI & SEO → ML & retrieval →
 * Claim verification pilot).
 *
 * An editor opts a Calendar article's draft in from its review page. That starts claim_verification_flow (seo-agent):
 * its CrewAI verification step reads the draft's article text here (GET /editorial/claims/{draftId}), sends it to
 * moks-rag's POST /internal/v1/claims/verify (the agent makes that call, never this app) and reports the structured
 * result back (POST /editorial/claims/{draftId}/result), bound to the exact revision it checked. The review page shows
 * each claim's verdict and evidence. While a draft is in the pilot its Calendar item is not published
 * (publicationEligibility, reason "claim_pilot"); End pilot releases it and keeps the results. Approval, schedules and
 * the other publication rules are unchanged. Nothing here edits, approves or publishes a draft.
 *
 * Revision binding: a draft's revision is "sha256:" + the hex SHA-256 of its document's body_mdx as stored (the
 * callback that saves a draft stores the agent's document as JSON, so the string is kept exactly). The seo-agent
 * computes the same string in Python ("sha256:" + hashlib.sha256(body.encode()).hexdigest()). A result for another
 * revision is stored and shown as stale.
 */

export const CLAIM_PILOT_FLOW = "claim_verification_flow";
export const CLAIM_PILOT_ENV = "CLAIM_VERIFICATION_PILOT";
export const MAX_CLAIMS = 25;
const MAX_CITATIONS = 10;

/** Whether the pilot is switched on (an admin-saved value wins over the deployment's; default off). */
export function claimPilotEnabled(env: Env = process.env): boolean {
  return env[CLAIM_PILOT_ENV] === "on";
}

/** The revision a result is bound to: "sha256:" + hex SHA-256 of the body as UTF-8 (same as the seo-agent's). */
export function claimRevision(bodyMdx: string): string {
  return `sha256:${createHash("sha256").update(bodyMdx, "utf8").digest("hex")}`;
}

/** A draft's article body (document.body_mdx), or null when it has none. */
export function draftBodyOf(document: unknown): string | null {
  const doc = typeof document === "string" ? safeJson(document) : document;
  const body = doc && typeof doc === "object" ? (doc as { body_mdx?: unknown }).body_mdx : undefined;
  return typeof body === "string" && body.length > 0 ? body : null;
}

/** The current revision of a draft's document (null when it has no body). */
export function currentRevision(document: unknown): string | null {
  const body = draftBodyOf(document);
  return body === null ? null : claimRevision(body);
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

const titleOf = (document: unknown): string | null => {
  const doc = typeof document === "string" ? safeJson(document) : document;
  const t = doc && typeof doc === "object" ? (doc as { title?: unknown }).title : undefined;
  return typeof t === "string" && t.trim() ? t.slice(0, 300) : null;
};

/** A refusal with an HTTP status and a short code (the callbacks and the admin route map it). */
export class ClaimPilotError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
  }
}

export type ClaimPilotDeps = {
  db?: Db;
  env?: Env;
  kickoff?: (flow: typeof CLAIM_PILOT_FLOW, inputs: Record<string, unknown>, o: { actor?: string }) => Promise<{ run_id: string; existing: boolean }>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type DraftRow = { id: string; kind: string | null; status: string; calendar_id: string | null; document: unknown; post_status: string | null; latest: boolean; opted_in: boolean; opted_in_by: string | null; opted_in_at: string | Date | null };

async function draftRow(db: Db, draftId: string): Promise<DraftRow | null> {
  if (!UUID.test(draftId)) return null;
  const [r] = rowsOf<DraftRow>(
    await db.execute(sql`
      select d.id, d.kind, d.status, d.calendar_id, d.document, p.status as post_status,
        (d.calendar_id is not null and d.id = (select x.id from seo_drafts x where x.calendar_id = d.calendar_id and x.kind = d.kind order by x.created_at desc, x.id limit 1)) as latest,
        (o.draft_id is not null) as opted_in, o.opted_in_by, o.opted_in_at
      from seo_drafts d left join post p on p.id = d.article_id left join seo_claim_pilot_drafts o on o.draft_id = d.id
      where d.id = ${draftId}`),
  );
  return r ?? null;
}

const notFound = () => new ClaimPilotError("Draft not found.", 404, "not_found");

// ---------------------------------------------------------------------------------------------------------------------
// The seo-agent's callbacks (lib/seo-agent/internal-server.ts, under /internal/seo-agent with its callback token).

/** GET /editorial/claims/{draftId}: whether the pilot is on and the draft opted in, its revision, and its text when both. */
export async function claimsSourceCallback(draftId: string, deps: ClaimPilotDeps = {}) {
  const db = deps.db ?? (await getDb());
  const d = await draftRow(db, draftId);
  if (!d) throw notFound();
  const enabled = claimPilotEnabled(await runtimeEnv(deps.env, { fresh: true }));
  const optedIn = Boolean(d.opted_in);
  const text = enabled && optedIn ? draftBodyOf(d.document) : null;
  return { enabled, optedIn, draftId: d.id, revision: currentRevision(d.document), title: titleOf(d.document), text };
}

const VERDICTS = ["supported", "contradicted", "insufficient_evidence"] as const;
export type PilotVerdict = (typeof VERDICTS)[number];
export const RESULT_STATUSES = ["complete", "partial", "unavailable", "timeout", "disabled", "error"] as const;
export type PilotStatus = (typeof RESULT_STATUSES)[number];
/** Statuses that mean the verifier (or its provider) did not answer: never an evidence gap. */
export const FAILURE_STATUSES: ReadonlySet<PilotStatus> = new Set(["unavailable", "timeout", "disabled", "error"]);

const cut = (max: number) => z.string().max(max * 4).transform((s) => s.slice(0, max));
const optText = (max: number) => cut(max).nullable().optional().transform((s) => (s === undefined || s === null || s === "" ? null : s));
const id = z.union([z.string(), z.number()]).transform((v) => String(v).slice(0, 200));

/** Only an https address is kept as a citation's link. */
export function httpsOnly(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 2000) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
}

const citationSchema = z.object({
  citation_id: id,
  doc_id: id,
  chunk_id: id,
  collection: cut(100),
  title: optText(300),
  source_url: z.unknown().optional().transform(httpsOnly),
  excerpt: cut(2000),
  stance: z.enum(["supports", "contradicts"]),
});
const claimSchema = z.object({
  claim_id: id,
  text: cut(2000),
  verdict: z.enum(VERDICTS),
  reason: optText(60),
  rationale: optText(2000),
  citations: z.array(citationSchema).max(50).default([]).transform((c) => c.slice(0, MAX_CITATIONS)),
  retrieval_attempts: z.number().int().min(0).max(1000).nullable().optional(),
});
export type PilotCitation = z.output<typeof citationSchema>;
export type PilotClaim = z.output<typeof claimSchema>;

const summaryValue = z.union([z.number(), z.string().max(400), z.boolean(), z.null()]);
const count = z.number().int().min(0).max(10_000);
/**
 * KAN-251: how many of the claims the verifier selected from this revision it checked (moks-rag's `coverage`).
 * "Selected" claims are the ones extracted or sent for checking, never every claim in the article.
 */
const coverageSchema = z
  .object({
    source: z.enum(["request", "model"]).nullable().optional(),
    selected: count,
    checked: count,
    unchecked: count,
    limit: z.number().int().min(1).max(10_000).nullable().optional(),
    cap_reached: z.boolean(),
    over_cap: count.nullable().optional(),
    duplicates: count.nullable().optional(),
  })
  .refine((c) => c.checked + c.unchecked === c.selected, "checked + unchecked must equal selected")
  .refine((c) => !c.over_cap || c.cap_reached, "over_cap needs cap_reached");
export type PilotCoverageInput = z.output<typeof coverageSchema>;
const resultSchema = z.object({
  revision: z.string().regex(/^sha256:[0-9a-f]{64}$/, "must be sha256:<64 hex>"),
  runId: optText(100),
  status: z.enum(RESULT_STATUSES),
  verifier: optText(100),
  model: optText(100),
  requestId: optText(200),
  claims: z.array(claimSchema).max(200).default([]),
  summary: z
    .record(z.string().max(60), summaryValue)
    .default({})
    .refine((s) => Object.keys(s).length <= 40, "at most 40 keys"),
  latencyMs: z.number().int().min(0).max(86_400_000).nullable().optional(),
  usage: z
    .object({
      llm_calls: z.number().int().min(0).max(100_000).nullable().optional(),
      tokens: z.number().int().min(0).max(2_000_000_000).nullable().optional(),
      cost_usd: z.number().min(0).max(100_000).nullable().optional(),
    })
    .nullable()
    .optional(),
  error: optText(2000),
  coverage: coverageSchema.nullable().optional(),
})
  .refine((b) => !b.coverage || b.coverage.selected === b.claims.length, { message: "coverage.selected must equal the number of claims", path: ["coverage"] })
  .refine((b) => !b.coverage || !FAILURE_STATUSES.has(b.status), { message: "a failed run carries no coverage", path: ["coverage"] });

/** The coverage as flat keys of the stored summary (jsonb, no migration): coverage_selected, coverage_checked, … */
function coverageSummary(c: PilotCoverageInput | null | undefined): Record<string, number | string | boolean | null> {
  if (!c) return {};
  return {
    coverage_source: c.source ?? null,
    coverage_selected: c.selected,
    coverage_checked: c.checked,
    coverage_unchecked: c.unchecked,
    coverage_limit: c.limit ?? null,
    coverage_cap_reached: c.cap_reached,
    coverage_over_cap: c.over_cap ?? 0,
    coverage_duplicates: c.duplicates ?? 0,
  };
}

function parseResult(body: unknown) {
  const r = resultSchema.safeParse(body ?? {});
  if (!r.success) throw new ClaimPilotError(`Invalid request: ${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  return r.data;
}

/** POST /editorial/claims/{draftId}/result: store a result for the draft; `stale` when it checked another revision. */
export async function claimsResultCallback(draftId: string, body: unknown, deps: ClaimPilotDeps = {}) {
  const db = deps.db ?? (await getDb());
  const d = await draftRow(db, draftId);
  if (!d) throw notFound();
  if (!claimPilotEnabled(await runtimeEnv(deps.env, { fresh: true }))) throw new ClaimPilotError("disabled", 409, "disabled");
  if (!d.opted_in) throw new ClaimPilotError("not_opted_in", 409, "not_opted_in");
  const b = parseResult(body);
  const claims = b.claims.slice(0, MAX_CLAIMS);
  const summary = { ...b.summary, ...coverageSummary(b.coverage), ...(b.claims.length > MAX_CLAIMS ? { claims_received: b.claims.length, claims_kept: MAX_CLAIMS } : {}) };
  const [row] = rowsOf<{ id: string }>(
    await db.execute(sql`
      insert into seo_claim_verifications (draft_id, revision, status, verifier, model, run_id, request_id, claims, summary, latency_ms, llm_calls, tokens, cost_usd, error)
      values (${d.id}, ${b.revision}, ${b.status}, ${b.verifier}, ${b.model}, ${b.runId}, ${b.requestId}, ${JSON.stringify(claims)}::jsonb, ${JSON.stringify(summary)}::jsonb,
        ${b.latencyMs ?? null}, ${b.usage?.llm_calls ?? null}, ${b.usage?.tokens ?? null}, ${b.usage?.cost_usd ?? null}, ${b.error})
      returning id`),
  );
  const stale = b.revision !== currentRevision(d.document);
  log.info("claim verification stored", { operation: "claim_pilot", draftId: d.id, status: b.status, claims: claims.length, coverage: b.coverage ? `${b.coverage.checked}/${b.coverage.selected}` : null, stale });
  return { id: row!.id, stale };
}

// ---------------------------------------------------------------------------------------------------------------------
// The admin side (app/api/admin/seo/drafts/[id]/claim-verification/route.ts).

/** Why a draft cannot join the pilot (null: it can). Only a Calendar article's draft, before it is published. */
function ineligible(d: DraftRow): string | null {
  const doc = typeof d.document === "string" ? safeJson(d.document) : d.document;
  if (d.kind !== "new_article" || !d.calendar_id || (doc && typeof doc === "object" && "news" in doc)) return "Only a Calendar article's draft can join the claim verification pilot.";
  if (d.post_status === "published") return "This article is already published: only an unpublished draft can join the pilot.";
  if (["scheduled", "publishing", "published", "rolled_back", "rejected"].includes(d.status)) return `This draft is ${d.status.replace(/_/g, " ")}: only an unpublished draft can join the pilot.`;
  if (!d.latest) return "A newer draft of this article exists: open it to check its claims.";
  if (!draftBodyOf(d.document)) return "This draft has no article text to check yet.";
  return null;
}

/** Opt a draft in (or check it again when it already is) and start claim_verification_flow for it. */
export async function startClaimVerification(actor: { label: string }, draftId: string, deps: ClaimPilotDeps = {}) {
  const db = deps.db ?? (await getDb());
  if (!claimPilotEnabled(await runtimeEnv(deps.env))) throw new ClaimPilotError("The claim verification pilot is switched off (Settings → AI & SEO → ML & retrieval → Claim verification pilot).", 409, "disabled");
  const d = await draftRow(db, draftId);
  if (!d) throw notFound();
  const why = ineligible(d);
  if (why) throw new ClaimPilotError(why, 409, "not_eligible");
  await db.execute(sql`insert into seo_claim_pilot_drafts (draft_id, opted_in_by) values (${d.id}, ${actor.label}) on conflict (draft_id) do nothing`);
  const kickoff = deps.kickoff ?? (async (flow, inputs, o) => (await import("../seo-agent/client")).kickoff(flow, inputs, o));
  const revision = currentRevision(d.document);
  try {
    const r = await kickoff(CLAIM_PILOT_FLOW, { draft_id: d.id }, { actor: actor.label });
    return { optedIn: true, started: true, runId: r.run_id, revision, message: r.existing ? "A verification run for this draft is already going; this page shows its result when it ends." : "Checking the draft's claims against the knowledge base; this page shows the result when the run ends." };
  } catch (e) {
    const { AgentError } = await import("../seo-agent/client");
    if (!(e instanceof AgentError)) throw e;
    log.warn("claim verification flow did not start", { operation: "claim_pilot", draftId: d.id, reason: e.message });
    return { optedIn: true, started: false, runId: null, revision, message: `The draft is in the pilot, but the SEO agent did not start the check (${e.message}). Use Verify again later.` };
  }
}

/** End the pilot for a draft: its opt-in goes (publishing works again under the usual rules), its results stay. */
export async function endClaimPilot(draftId: string, deps: ClaimPilotDeps = {}) {
  const db = deps.db ?? (await getDb());
  const d = await draftRow(db, draftId);
  if (!d) throw notFound();
  const removed = rowsOf(await db.execute(sql`delete from seo_claim_pilot_drafts where draft_id = ${d.id} returning draft_id`)).length > 0;
  return { optedIn: false, removed };
}

/** Whether a draft is in the pilot. */
export async function draftInClaimPilot(draftId: string, db?: Db): Promise<boolean> {
  db ??= await getDb();
  return rowsOf(await db.execute(sql`select 1 from seo_claim_pilot_drafts where draft_id = ${draftId}`)).length > 0;
}

/** The publication hold of a Calendar item: one of its drafts is in the pilot (publicationEligibility). */
export async function claimPilotHold(calendarId: string, db?: Db): Promise<boolean> {
  db ??= await getDb();
  return rowsOf(await db.execute(sql`select 1 from seo_claim_pilot_drafts o join seo_drafts d on d.id = o.draft_id where d.calendar_id = ${calendarId} limit 1`)).length > 0;
}

export const CLAIM_PILOT_HOLD_MESSAGE = "In the claim-verification pilot: publishing is off for pilot drafts. End the pilot for this draft to publish it.";

// ---------------------------------------------------------------------------------------------------------------------
// The review page's panel (components/editorial/ClaimPilotPanel.tsx).

export const VERDICT_WORDS: Record<PilotVerdict, string> = { supported: "Supported", contradicted: "Contradicted", insufficient_evidence: "Insufficient evidence" };
export const REASON_WORDS: Record<string, string> = {
  no_evidence: "nothing in the knowledge base bears on it",
  not_decided: "the verifier could not decide from the evidence",
  invalid_citations: "the verifier's citations did not match the retrieved evidence",
  conflicting_evidence: "the evidence disagrees with itself",
  time_budget: "not checked: the time budget ran out",
};
export const STATUS_WORDS: Record<PilotStatus, string> = {
  complete: "Complete",
  partial: "Partial: some claims were not checked",
  unavailable: "the claim verifier was unavailable",
  timeout: "the claim verifier timed out",
  disabled: "the claim verifier is switched off in moks-rag",
  error: "the claim verifier failed",
};

export const reasonWords = (reason: string | null | undefined): string | null => (reason ? (REASON_WORDS[reason] ?? reason.replace(/_/g, " ")) : null);

/**
 * KAN-251: what one result says about coverage. `recorded` is false for a result stored before coverage existed:
 * its counts come from the stored claims, and whether the extraction limit was reached is unknown (null).
 */
export type PilotCoverage = {
  recorded: boolean;
  selected: number;
  checked: number;
  unchecked: number;
  limit: number | null;
  capReached: boolean | null;
  overCap: number | null;
};
/** failure: a dependency error; empty: no claim selected; partial: the time budget ran out; capped: the extraction limit was reached. */
export type PilotCoverageState = "failure" | "empty" | "partial" | "capped" | "complete";

const intOf = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);

/** The coverage of a stored result: its recorded keys when they agree with its claims, else counted from the claims. */
export function pilotCoverage(summary: unknown, claims: PilotClaim[]): PilotCoverage {
  const s = (summary && typeof summary === "object" ? summary : {}) as Record<string, unknown>;
  const unchecked = claims.filter((c) => c?.reason === "time_budget").length;
  const selected = intOf(s.coverage_selected);
  const kept = intOf(s.claims_kept);
  const fits = selected !== null && (selected === claims.length || (kept !== null && kept === claims.length));
  if (fits && typeof s.coverage_cap_reached === "boolean") {
    const recUnchecked = intOf(s.coverage_unchecked) ?? unchecked;
    return {
      recorded: true,
      selected: selected!,
      checked: intOf(s.coverage_checked) ?? selected! - recUnchecked,
      unchecked: recUnchecked,
      limit: intOf(s.coverage_limit),
      capReached: s.coverage_cap_reached,
      overCap: intOf(s.coverage_over_cap),
    };
  }
  return { recorded: false, selected: claims.length, checked: claims.length - unchecked, unchecked, limit: null, capReached: null, overCap: null };
}

export function pilotCoverageState(status: PilotStatus, c: PilotCoverage | null): PilotCoverageState {
  if (FAILURE_STATUSES.has(status) || !c) return "failure";
  if (c.selected === 0) return "empty";
  if (c.unchecked > 0 || status === "partial") return "partial";
  if (c.capReached) return "capped";
  return "complete";
}

export const COVERAGE_STATE_WORDS: Record<PilotCoverageState, string> = {
  failure: "Verification unavailable",
  empty: "No claims selected",
  partial: "Partial: some selected claims were not checked",
  capped: "Extraction limit reached",
  complete: "Complete for the selected claims",
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The panel's coverage lines. Coverage is always about selected claims, never every claim in the article. */
export function coverageLines(state: PilotCoverageState, c: PilotCoverage | null): string[] {
  if (state === "failure" || !c) return [];
  if (state === "empty") return ["No checkable claim was selected from this revision, so nothing was checked. That does not mean the article has no claims."];
  const lines = [`Checked ${c.checked} of ${plural(c.selected, "selected claim")}. Selected claims are the ones picked from this revision for checking, not necessarily every claim in the article.`];
  if (c.unchecked > 0) lines.push(`The time budget ran out before ${plural(c.unchecked, "selected claim")} could be checked.`);
  else if (state === "partial") lines.push("The run ended early, so the result may not cover every selected claim.");
  if (c.capReached) lines.push(`The extraction limit${c.limit ? ` of ${c.limit} claims` : ""} was reached${c.overCap ? ` (${plural(c.overCap, "more claim")} found than the limit allows)` : ""}, so the article may hold claims that were not selected.`);
  if (!c.recorded) lines.push("This result was stored before coverage was recorded, so whether the extraction limit was reached is not known.");
  return lines;
}

export type PilotResultView = {
  id: string;
  status: PilotStatus;
  failure: boolean;
  /** "Verification unavailable: …" for a provider failure, null otherwise. */
  failureText: string | null;
  revision: string;
  stale: boolean;
  createdAt: string;
  verifier: string | null;
  model: string | null;
  latencyMs: number | null;
  costUsd: number | null;
  llmCalls: number | null;
  tokens: number | null;
  error: string | null;
  counts: Record<PilotVerdict, number>;
  claims: PilotClaim[];
  /** KAN-251: null for a failed run (nothing was checked). */
  coverage: PilotCoverage | null;
  state: PilotCoverageState;
};
export type PilotView = {
  enabled: boolean;
  eligible: boolean;
  optedIn: boolean;
  optedInBy: string | null;
  optedInAt: string | null;
  currentRevision: string | null;
  results: number;
  latest: PilotResultView | null;
};

const num = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);

/** What the review page shows for a draft; null when the draft does not exist. */
export async function claimPilotView(draftId: string, deps: ClaimPilotDeps = {}): Promise<PilotView | null> {
  const db = deps.db ?? (await getDb());
  const d = await draftRow(db, draftId);
  if (!d) return null;
  const enabled = claimPilotEnabled(await runtimeEnv(deps.env));
  const current = currentRevision(d.document);
  const rows = rowsOf<Record<string, unknown>>(await db.execute(sql`select *, count(*) over ()::int as total from seo_claim_verifications where draft_id = ${d.id} order by created_at desc, id limit 1`));
  const r = rows[0];
  let latest: PilotResultView | null = null;
  if (r) {
    const status = r.status as PilotStatus;
    const claims = (typeof r.claims === "string" ? safeJson(r.claims) : r.claims) as PilotClaim[] | null;
    const list = Array.isArray(claims) ? claims : [];
    const failure = FAILURE_STATUSES.has(status);
    const counts: Record<PilotVerdict, number> = { supported: 0, contradicted: 0, insufficient_evidence: 0 };
    for (const c of list) if (c && c.verdict in counts) counts[c.verdict] += 1;
    const summary = typeof r.summary === "string" ? safeJson(r.summary) : r.summary;
    const coverage = failure ? null : pilotCoverage(summary, list);
    latest = {
      id: String(r.id),
      status,
      failure,
      failureText: failure ? `Verification unavailable: ${STATUS_WORDS[status]}${r.error ? ` (${String(r.error).slice(0, 300)})` : ""}.` : null,
      revision: String(r.revision),
      stale: String(r.revision) !== current,
      createdAt: iso(r.created_at)!,
      verifier: (r.verifier as string | null) ?? null,
      model: (r.model as string | null) ?? null,
      latencyMs: num(r.latency_ms),
      costUsd: num(r.cost_usd),
      llmCalls: num(r.llm_calls),
      tokens: num(r.tokens),
      error: (r.error as string | null) ?? null,
      counts,
      claims: failure ? [] : list,
      coverage,
      state: pilotCoverageState(status, coverage),
    };
  }
  return { enabled, eligible: ineligible(d) === null, optedIn: Boolean(d.opted_in), optedInBy: d.opted_in_by, optedInAt: iso(d.opted_in_at), currentRevision: current, results: r ? Number(r.total) : 0, latest };
}

/** Whether the review page shows the panel: the pilot is on for an eligible draft, or the draft has an opt-in or results. */
export const showPilotPanel = (v: PilotView | null): v is PilotView => !!v && ((v.enabled && v.eligible) || v.optedIn || v.results > 0);
