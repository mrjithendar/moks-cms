import { createHash } from "node:crypto";

/**
 * Safety checks for Lab experiment media (KAN-215, D-420). Pure: no database, storage or network.
 *
 * Every visual is one of two origins:
 *  - captured during the run by the recipe runner on the isolated automation display (the Job's own Xvfb, :90 to
 *    :139, or a headless browser): screenshots, terminal transcripts and browser recordings;
 *  - rendered offline after the run from stored data: charts (from a validated benchmark summary), clips and GIFs
 *    (bounded FFmpeg jobs over a captured recording).
 * Nothing else is accepted: no generated or "illustrative" screenshot, no capture from the owner's desktop session.
 *
 * Sensitive details are handled before anything is stored: terminal text is redacted (credentials, e-mail addresses,
 * home folders), a screenshot whose text layer holds such a detail is blocked (pixels are not edited), and a file of
 * the wrong type, a script inside an SVG or a file over its size limit is blocked.
 */

export const MEDIA_VERSION = "lab-media/v1";
export const KINDS = ["chart", "screenshot", "terminal", "recording", "clip", "gif"] as const;
export type MediaKind = (typeof KINDS)[number];
export const CAPTURED_KINDS: readonly MediaKind[] = ["screenshot", "terminal", "recording"];
export const RENDERED_KINDS: readonly MediaKind[] = ["chart", "clip", "gif"];

const KiB = 1024;
const MiB = 1024 * KiB;
/** Largest file kept per kind; a larger one is refused before it is stored. */
export const MAX_BYTES: Record<MediaKind, number> = { chart: 512 * KiB, screenshot: 8 * MiB, terminal: 1 * MiB, recording: 20 * MiB, clip: 15 * MiB, gif: 8 * MiB };
/** How long each kind is kept before its bytes are removed (days). Approved files stay until then too. */
export const RETENTION_DAYS: Record<MediaKind, number> = { chart: 730, screenshot: 365, terminal: 365, recording: 90, clip: 180, gif: 180 };
/** Failed or quarantined assets keep their source data this long for a reviewed regeneration. */
export const HOLD_DAYS = 30;

/** Accepted file types per kind, checked against the bytes, not the name. */
export const CONTENT_TYPES: Record<MediaKind, readonly string[]> = {
  chart: ["image/svg+xml"],
  screenshot: ["image/png"],
  terminal: ["image/svg+xml"],
  recording: ["video/webm"],
  clip: ["video/webm", "video/mp4"],
  gif: ["image/gif"],
};
export const EXTENSIONS: Record<string, string> = { "image/svg+xml": "svg", "image/png": "png", "video/webm": "webm", "video/mp4": "mp4", "image/gif": "gif" };

/** The isolated automation display: the Job's own Xvfb (lab_probes.virtual_display starts at :90) or none. */
export const JOB_DISPLAYS = { first: 90, last: 139 } as const;

export function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The type the bytes say they are, or null. */
export function sniff(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString("latin1"))) return "image/gif";
  if (bytes.length >= 4 && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return "video/webm";
  if (bytes.length >= 12 && bytes.subarray(4, 8).toString("latin1") === "ftyp") return "video/mp4";
  const head = bytes.subarray(0, 512).toString("utf8").replace(/^\uFEFF/, "").trimStart();
  if (/^(<\?xml[^>]*\?>\s*)?<svg[\s>]/.test(head)) return "image/svg+xml";
  return null;
}

export type Finding = { code: string; detail: string };

/**
 * Credentials, by shape (same families as seo-agent/app/redaction.py), plus personal details a capture must not carry.
 * seo-agent/tests/fixtures/secret_samples.json is checked against both (tests/lab-secret-samples.test.ts).
 */
const SENSITIVE: { code: string; re: RegExp; keep?: (m: RegExpExecArray) => string }[] = [
  { code: "private_key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g },
  { code: "anthropic_key", re: /\bsk-ant-[A-Za-z0-9_-]{16,}/g },
  { code: "openai_key", re: /\bsk-(proj-)?[A-Za-z0-9_-]{20,}/g },
  { code: "github_token", re: /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g },
  { code: "aws_access_key", re: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { code: "aws_secret_key", re: /\baws_secret_access_key\s*[=:]\s*[A-Za-z0-9/+]{40}\b/gi },
  { code: "slack_token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { code: "jwt", re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  { code: "bearer", re: /\b(bearer|basic)\s+[A-Za-z0-9._~+/-]{12,}=*/gi },
  { code: "url_credentials", re: /:\/\/[^/\s:@]{1,100}:[^/\s@]{1,200}@/g },
  // KAN-188 (review finding 5): Google API keys, Stripe secret and restricted keys.
  { code: "google_api_key", re: /\bAIza[0-9A-Za-z_-]{35}/g },
  { code: "stripe_key", re: /\b[sr]k_(live|test)_[0-9A-Za-z]{16,}/g },
  // A name that ends in a secret word, then = or :, so GITHUB_TOKEN=, DB_PASSWORD=, PGPASSWORD= and client_secret: are
  // caught (before KAN-188 only the bare words were); max_tokens and TOKEN_COUNT are not. Same rule as seo-agent.
  { code: "assignment", re: /\b[A-Za-z0-9_]*(password|passwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|token)\s*[=:]\s*[^\s,;&"']{4,}/gi },
  { code: "email", re: /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}\b/g },
  { code: "home_folder", re: /(\/home\/[a-z_][a-z0-9_-]{0,31}|\/root|\/run\/user\/\d+|\/Users\/[A-Za-z0-9._-]{1,64})(?=[\/\s:'"]|$)/g },
];

export const MASK = "[redacted]";

/** What in the text is sensitive (codes and counts only; the matched text is never returned). */
export function scanText(text: string): Finding[] {
  const out: Finding[] = [];
  for (const { code, re } of SENSITIVE) {
    re.lastIndex = 0;
    const n = text.match(re)?.length ?? 0;
    if (n) out.push({ code, detail: `${n} match(es)` });
  }
  return out;
}

/** The text with every sensitive detail replaced, and how many replacements were made. */
export function redactText(text: string): { text: string; redactions: number } {
  let out = text;
  let redactions = 0;
  for (const { re } of SENSITIVE) {
    re.lastIndex = 0;
    out = out.replace(re, () => {
      redactions += 1;
      return MASK;
    });
  }
  return { text: out, redactions };
}

/** An SVG must be a picture only: no script, no event handler, no embedded document, no reference outside itself. */
export function svgFindings(svg: string): Finding[] {
  const out: Finding[] = [];
  if (/<script[\s>]/i.test(svg)) out.push({ code: "svg_script", detail: "the SVG contains a script" });
  if (/\son[a-z]+\s*=/i.test(svg)) out.push({ code: "svg_handler", detail: "the SVG contains an event handler" });
  if (/<foreignObject[\s>]/i.test(svg)) out.push({ code: "svg_foreign", detail: "the SVG embeds another document" });
  if (/(href|src)\s*=\s*["']\s*(?!#)[^"']+["']/i.test(svg)) out.push({ code: "svg_external", detail: "the SVG references something outside itself" });
  if (/<!ENTITY/i.test(svg)) out.push({ code: "svg_entity", detail: "the SVG declares entities" });
  return out;
}

export type DisplayInfo = { kind: "job-xvfb" | "headless" | string; number?: number | null; session?: string | null };

/**
 * A capture is allowed only from the isolated automation display: a headless browser, or the Job's own Xvfb on :90
 * to :139 inside a Lab Job session. Display :0, :10 and up (the owner's GNOME and xrdp sessions) and anything that
 * names a host are personal sessions and refused.
 */
export function displayFindings(kind: MediaKind, d: DisplayInfo | null | undefined): Finding[] {
  if (kind === "terminal") return d && d.session && d.session !== "lab-job" ? [{ code: "personal_session", detail: "terminal captures come only from a Lab Job" }] : [];
  if (!d) return [{ code: "no_display", detail: "the capture does not say which display it came from" }];
  if (d.session !== "lab-job") return [{ code: "personal_session", detail: `captures come only from a Lab Job, not a ${d.session ?? "unnamed"} session` }];
  if (d.kind === "headless") return [];
  if (d.kind !== "job-xvfb") return [{ code: "personal_session", detail: `display kind ${String(d.kind).slice(0, 40)} is not the isolated automation display` }];
  const n = d.number;
  if (typeof n !== "number" || !Number.isInteger(n)) return [{ code: "no_display", detail: "the Job's display number is missing" }];
  if (n < JOB_DISPLAYS.first || n > JOB_DISPLAYS.last) return [{ code: "personal_session", detail: `display :${n} is not a Lab Job display (:${JOB_DISPLAYS.first} to :${JOB_DISPLAYS.last})` }];
  return [];
}

export type Check = { ok: boolean; contentType: string | null; sha256: string; bytes: number; findings: Finding[] };

/** Type, size and content checks of a file about to be stored. */
export function checkFile(kind: MediaKind, bytes: Buffer, opts: { textLayer?: string | null } = {}): Check {
  const findings: Finding[] = [];
  const contentType = sniff(bytes);
  if (bytes.length === 0) findings.push({ code: "empty", detail: "the file is empty" });
  if (bytes.length > MAX_BYTES[kind]) findings.push({ code: "oversized", detail: `${bytes.length} bytes; ${kind} files may be at most ${MAX_BYTES[kind]}` });
  if (!contentType || !CONTENT_TYPES[kind].includes(contentType)) findings.push({ code: "wrong_type", detail: `a ${kind} must be ${CONTENT_TYPES[kind].join(" or ")}, got ${contentType ?? "an unknown type"}` });
  if (contentType === "image/svg+xml") {
    const text = bytes.toString("utf8");
    findings.push(...svgFindings(text));
    findings.push(...scanText(text).map((f) => ({ code: `sensitive_${f.code}`, detail: f.detail })));
  }
  if (kind === "screenshot") {
    if (typeof opts.textLayer !== "string") findings.push({ code: "no_text_layer", detail: "the screenshot came without the page's text, so it cannot be checked for sensitive details" });
    else findings.push(...scanText(opts.textLayer).map((f) => ({ code: `sensitive_${f.code}`, detail: `in the page's text: ${f.detail}` })));
  }
  return { ok: findings.length === 0, contentType, sha256: sha256(bytes), bytes: bytes.length, findings };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const CONTROL = /\u001b\[[0-9;?]*[ -/]*[@-~]|[\u0000-\u0008\u000b-\u001f\u007f]/g;

export const TERMINAL_LIMITS = { columns: 120, lines: 60 } as const;

/**
 * A terminal transcript drawn as an SVG, offline, from text that has already been redacted: monospace, one line per
 * row, cut at 120 columns and 60 lines (the cut is stated in the picture). Deterministic: the same text gives the
 * same bytes.
 */
export function renderTerminal(redacted: string, title: string): string {
  const all = redacted.replace(/\r\n?/g, "\n").replace(CONTROL, "").split("\n");
  const cut = all.length > TERMINAL_LIMITS.lines;
  const lines = all.slice(0, TERMINAL_LIMITS.lines).map((l) => (l.length > TERMINAL_LIMITS.columns ? `${l.slice(0, TERMINAL_LIMITS.columns - 1)}…` : l));
  if (cut) lines.push(`… ${all.length - TERMINAL_LIMITS.lines} more line(s) not shown`);
  const lh = 18;
  const w = 8 * TERMINAL_LIMITS.columns + 32;
  const h = 40 + lh * lines.length + 16;
  const rows = lines.map((l, i) => `<text x="16" y="${52 + i * lh}" xml:space="preserve">${esc(l)}</text>`).join("");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(title)}">` +
    `<title>${esc(title)}</title><rect width="${w}" height="${h}" rx="8" fill="#0f172a"/>` +
    `<text x="16" y="26" fill="#94a3b8" font-family="ui-monospace,Menlo,Consolas,monospace" font-size="13">${esc(title)}</text>` +
    `<g fill="#e2e8f0" font-family="ui-monospace,Menlo,Consolas,monospace" font-size="13">${rows}</g></svg>`
  );
}
