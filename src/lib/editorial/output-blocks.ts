import { createHash } from "node:crypto";
import { LAB_COMMAND_MAX } from "./lab-transcript";

/**
 * Command output blocks in an article and the lab recordings behind them (D-202 check, D-206 editor actions, KAN-47).
 *
 * The same rules as the seo-agent's `app/execution/evidence.py` (output_blocks, matches_recording, evidence_entry), so
 * the editor shows exactly what the agent's output check flags. Keep the two in step: tests/output-blocks.test.ts pins
 * the cases evidence.py's tests pin.
 */

export type Recording = {
  id: string;
  via: string;
  mode: string;
  command: string;
  exit_code: number;
  stdout: string;
  stderr: string;
  captured_at: string;
  run_id: string | null;
};

export type OutputBlock = {
  /** Position among the output blocks of the body (0-based). */
  index: number;
  /** The whole fence, opening line to closing line, as character offsets into the body. */
  start: number;
  end: number;
  fence: string;
  lang: string;
  code: string;
  evidence: string;
  source: string;
  firstLine: string;
  /** The command this block shows the output of: its own `$ ` prompt line, or the shell block right before it. */
  command: string | null;
};

export type BlockStatus = "recorded" | "quoted" | "unrecorded" | "differs";

const FENCE_RE = /^([ \t]*)(`{3,}|~{3,})([A-Za-z0-9_+-]*)([^\n]*)\n([\s\S]*?)^\1\2[ \t]*$/gm;
const EVIDENCE_ATTR_RE = /\bevidence\s*=\s*"([^"]*)"/;
const SOURCE_ATTR_RE = /\bsource\s*=\s*"([^"]*)"/;
const VERIFY_ATTR_RE = /\bverify\s*=\s*"/;
const SHELL_LANGS = new Set(["bash", "sh", "shell", "zsh"]);
const OUTPUT_LANGS = new Set(["output", "console", "shell-session", "terminal"]);
const PLAIN_LANGS = new Set(["", "text", "plaintext", "txt"]);
const ELISION = new Set(["...", "…", "[...]", "[…]"]);

const lines = (text: string) => (text ?? "").replace(/\r\n/g, "\n").split("\n").map((l) => l.replace(/\s+$/, ""));

export function contentLines(text: string): string[] {
  const out = lines(text);
  while (out.length && !out[0]!.trim()) out.shift();
  while (out.length && !out[out.length - 1]!.trim()) out.pop();
  return out;
}

function promptWithOutput(code: string): boolean {
  let seenPrompt = false;
  for (const l of contentLines(code)) {
    const s = l.trim();
    if (s.startsWith("$ ")) seenPrompt = true;
    else if (seenPrompt && s && !s.startsWith("#")) return true;
  }
  return false;
}

/** The first command a shell block runs (comments and blank lines skipped, a `$ ` prompt removed). */
export function firstCommand(code: string): string | null {
  for (const l of contentLines(code)) {
    const s = l.trim().replace(/^\$\s+/, "");
    if (s && !s.startsWith("#")) return s;
  }
  return null;
}

export function outputBlocks(body: string): OutputBlock[] {
  const out: OutputBlock[] = [];
  let prevEnd = -1;
  let prevShell = false;
  // The code of the fence before, when it was a shell block: a plain block right after it shows that command's output.
  let prevShellCode: string | null = null;
  for (const m of (body ?? "").matchAll(FENCE_RE)) {
    const start = m.index!;
    const end = start + m[0].length;
    const lang = (m[3] ?? "").toLowerCase();
    const attrs = m[4] ?? "";
    const code = m[5] ?? "";
    const rightAfterShell = prevShell && !body.slice(prevEnd, start).trim();
    const isOutput =
      !VERIFY_ATTR_RE.test(attrs) && (EVIDENCE_ATTR_RE.test(attrs) || OUTPUT_LANGS.has(lang) || (SHELL_LANGS.has(lang) && promptWithOutput(code)) || (PLAIN_LANGS.has(lang) && rightAfterShell));
    const content = contentLines(code);
    if (isOutput && content.length) {
      const prompt = content.find((l) => l.trim().startsWith("$ "));
      const command = prompt ? prompt.trim().slice(2).trim() : rightAfterShell && prevShellCode !== null ? firstCommand(prevShellCode) : null;
      out.push({
        index: out.length,
        start,
        end,
        fence: m[2]!,
        lang,
        code,
        evidence: (EVIDENCE_ATTR_RE.exec(attrs)?.[1] ?? "").trim(),
        source: (SOURCE_ATTR_RE.exec(attrs)?.[1] ?? "").trim(),
        firstLine: content[0]!.trim().slice(0, 200),
        command: command || null,
      });
    }
    prevEnd = end;
    prevShell = SHELL_LANGS.has(lang) || OUTPUT_LANGS.has(lang);
    prevShellCode = SHELL_LANGS.has(lang) ? code : null;
  }
  return out;
}

function withoutPrompt(blockLines: string[], command: string): string[] {
  const cmd = lines(command).map((l) => l.trim()).filter(Boolean);
  let i = 0;
  while (i < blockLines.length && blockLines[i]!.trimStart().startsWith("$ ") && i < cmd.length && blockLines[i]!.trimStart().slice(2).trim() === cmd[i]) i++;
  return blockLines.slice(i);
}

/** null when every line of the block is in the recording, in its order (lines may be left out); else the first line that is not. */
export function matchesRecording(code: string, rec: Pick<Recording, "stdout" | "stderr" | "command">): string | null {
  const recorded = [...contentLines(rec.stdout ?? ""), ...contentLines(rec.stderr ?? "")];
  let pos = 0;
  for (const line of withoutPrompt(contentLines(code), rec.command ?? "")) {
    if (!line.trim() || ELISION.has(line.trim())) continue;
    while (pos < recorded.length && recorded[pos] !== line) pos++;
    if (pos >= recorded.length) return line;
    pos++;
  }
  return null;
}

const sameCommand = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

/** The recording a block can use: the one it names, else the latest of its command that exited 0. */
export function recordingFor(block: OutputBlock, recordings: Recording[]): Recording | null {
  if (block.evidence) {
    const named = recordings.find((r) => r.id === block.evidence);
    if (named) return named;
  }
  if (!block.command) return null;
  const same = recordings.filter((r) => sameCommand(r.command, block.command!) && r.exit_code === 0);
  return same.length ? same[same.length - 1]! : null;
}

export function blockStatus(block: OutputBlock, recordings: Recording[], sourceUrls: string[]): { status: BlockStatus; badLine: string | null } {
  if (block.source && sourceUrls.map((u) => u.replace(/\/+$/, "")).includes(block.source.replace(/\/+$/, ""))) return { status: "quoted", badLine: null };
  const named = block.evidence ? recordings.find((r) => r.id === block.evidence) : undefined;
  if (!named) return { status: "unrecorded", badLine: null };
  const bad = matchesRecording(block.code, named);
  return bad === null ? { status: "recorded", badLine: null } : { status: "differs", badLine: bad };
}

/** A new recording, with the id evidence.py would give it. */
export function recordingEntry(input: { via: string; mode: string; command: string; exitCode: number; stdout: string; stderr: string; runId?: string | null }, now = new Date()): Recording {
  const capturedAt = now.toISOString().replace(/\.\d{3}Z$/, "+00:00");
  const stdout = (input.stdout ?? "").slice(0, 12_000);
  const stderr = (input.stderr ?? "").slice(0, 4_000);
  const digest = createHash("sha256").update(`${input.mode}\0${input.command}\0${input.stdout ?? ""}\0${input.stderr ?? ""}\0${capturedAt}`).digest("hex").slice(0, 12);
  return { id: `ev_${digest}`, via: input.via, mode: input.mode, command: input.command.slice(0, LAB_COMMAND_MAX), exit_code: input.exitCode, stdout, stderr, captured_at: capturedAt, run_id: input.runId ?? null };
}

/** The fence that shows a recording, as the writer is told to write it. */
export function recordedFence(rec: Recording, fence = "```"): string {
  const text = contentLines([rec.stdout, rec.stderr].filter((s) => s && s.trim()).join("\n")).join("\n") || "(no output)";
  // A fence inside the output would close ours: use a longer one.
  let f = fence;
  while (text.includes(f)) f += fence[0];
  return `${f}output evidence="${rec.id}"\n${text}\n${f}`;
}

/** The body with one block replaced (empty replacement: the block removed, with the blank lines around it tidied). */
export function replaceBlock(body: string, block: Pick<OutputBlock, "start" | "end">, replacement: string): string {
  const before = body.slice(0, block.start);
  const after = body.slice(block.end);
  if (replacement) return before + replacement + after;
  return (before.replace(/\n+$/, "\n") + after.replace(/^\n+/, "\n")).replace(/\n{3,}/g, "\n\n");
}

/** Read-only kubectl goes to the cluster lab (k3s-ro); anything else runs in the empty sandbox. */
export const labModeFor = (command: string) => (/^kubectl\s/.test(command.trim()) ? "k3s-ro" : "sandbox");

/** Recordings stored on a draft document (`document.lab_evidence`), defensively typed. */
export function recordingsOf(document: unknown): Recording[] {
  const doc = (typeof document === "string" ? JSON.parse(document) : document) as { lab_evidence?: unknown } | null;
  const list = Array.isArray(doc?.lab_evidence) ? doc!.lab_evidence : [];
  return list.filter((r): r is Recording => Boolean(r) && typeof r === "object" && typeof (r as Recording).id === "string" && typeof (r as Recording).command === "string");
}
