/**
 * Lab run transcripts (KAN-127): the seo-agent keeps one plain-text record per marked block of a draft (the command as
 * run, stdout, stderr, exit code, time taken), so the Review page shows why a block failed without opening Jaeger.
 * Crew drafts carry it as `document.lab_transcript`; a Git article's lab check stores it under `document.lab.transcript`
 * (D-201). The output is untrusted text: it is only ever rendered as text, never as HTML.
 */

/** The lab manager's own output caps (seo-agent execution/lab.py, evidence.py): nothing longer is kept. */
export const LAB_STDOUT_MAX = 12_000;
export const LAB_STDERR_MAX = 4_000;
export const LAB_COMMAND_MAX = 8_000; // owner 2026-12-14 (was 2,000): a session's blocks go to the lab as one command

/** KAN-125: a block's markers add skipped (lab="skip"), syntax_checked (lab="no_run") and output_mismatch (expect=…). */
export type LabOutcome = "passed" | "failed" | "not_verified" | "not_run" | "skipped" | "syntax_checked" | "output_mismatch";

export type LabBlock = {
  block: number;
  mode: string;
  command: string;
  outcome: LabOutcome;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** The command's own time when the lab pod reported it, else the whole run. */
  seconds: number | null;
  timedOut: boolean;
  /** The reasons of the block's flags: how a flag finds its block. */
  notes: string[];
};

const OUTCOMES = new Set<LabOutcome>(["passed", "failed", "not_verified", "not_run", "skipped", "syntax_checked", "output_mismatch"]);

const obj = (v: unknown): Record<string, unknown> | null => {
  const o = typeof v === "string" ? (() => { try { return JSON.parse(v) as unknown; } catch { return null; } })() : v;
  return o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>) : null;
};

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** One entry as the agent sends it, checked and capped; null when it is not one. */
export function labBlockOf(raw: unknown): LabBlock | null {
  const e = obj(raw);
  const block = num(e?.block);
  if (!e || block === null || typeof e.command !== "string") return null;
  const outcome = OUTCOMES.has(e.outcome as LabOutcome) ? (e.outcome as LabOutcome) : "not_verified";
  return {
    block,
    mode: String(e.mode ?? "sandbox").slice(0, 20),
    command: e.command.slice(0, LAB_COMMAND_MAX),
    outcome,
    exitCode: num(e.exit_code),
    stdout: String(e.stdout ?? "").slice(0, LAB_STDOUT_MAX),
    stderr: String(e.stderr ?? "").slice(0, LAB_STDERR_MAX),
    seconds: num(e.seconds),
    timedOut: e.timed_out === true,
    notes: (Array.isArray(e.notes) ? e.notes : []).map((n) => String(n)),
  };
}

/** A transcript entry as stored (snake_case, as the agent writes it on crew drafts). */
export type LabBlockRaw = {
  block: number;
  mode: string;
  command: string;
  outcome: LabOutcome;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  seconds: number | null;
  timed_out?: true;
  notes: string[];
};

/** A checked entry back in its stored form. */
export const labBlockRaw = (b: LabBlock): LabBlockRaw => ({
  block: b.block, mode: b.mode, command: b.command, outcome: b.outcome, exit_code: b.exitCode, stdout: b.stdout, stderr: b.stderr, seconds: b.seconds,
  ...(b.timedOut ? { timed_out: true as const } : {}), notes: b.notes,
});

/** The transcript stored on a draft document (crew draft or Git article), in block order. */
export function labTranscriptOf(document: unknown): LabBlock[] {
  const doc = obj(document);
  const raw = Array.isArray(doc?.lab_transcript) ? doc!.lab_transcript : Array.isArray(obj(doc?.lab)?.transcript) ? (obj(doc?.lab)!.transcript as unknown[]) : [];
  return raw.map(labBlockOf).filter((b): b is LabBlock => b !== null).sort((a, b) => a.block - b.block);
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * The block a flag's message is about, or null. A lab flag's message is "<command, clipped>: <reason>" (callbacks.ts
 * validateNewArticle, git-import.ts gitLabReportCallback): it ends with one of the block's notes and starts with the
 * command.
 */
export function labBlockForFlag(message: string, transcript: LabBlock[]): number | null {
  const m = squash(message);
  for (const b of transcript) {
    const cmd = squash(b.command);
    if (!cmd || !m.startsWith(cmd.slice(0, Math.min(cmd.length, 40)))) continue;
    if (b.notes.some((n) => n && m.endsWith(squash(n.slice(0, 500))))) return b.block;
  }
  return null;
}

/** The id of a block's transcript entry on the Review page. */
export const labBlockAnchor = (block: number) => `lab-block-${block}`;
