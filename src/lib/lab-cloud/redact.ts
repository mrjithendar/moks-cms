/**
 * Redaction for anything the cloud broker or the apply path logs, audits or returns to the admin (KAN-208, D-413).
 * Keys that name credential material are replaced whole; strings are scanned for AWS access key ids, session tokens and
 * JWTs (a workload identity token). Used on every log field and audit detail of src/lib/lab-cloud, and tested by
 * capturing the log output of a full issuance.
 */
const SECRET_KEY = /(secret|token|password|passphrase|credential|session_?token|access_?key|private_?key|signature)/i;
const PATTERNS: [RegExp, string][] = [
  [/\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, "[redacted-access-key-id]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, "[redacted-jwt]"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[redacted-private-key]"],
];

export function redactString(s: string): string {
  let out = s;
  for (const [re, by] of PATTERNS) out = out.replace(re, by);
  return out;
}

/** A deep copy with credential-like keys and values replaced. Never throws; cycles become "[cycle]". */
export function redact<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value === "string") return redactString(value) as T;
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Date) return value;
  if (seen.has(value as object)) return "[cycle]" as T;
  seen.add(value as object);
  if (Array.isArray(value)) return value.map((v) => redact(v, seen)) as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SECRET_KEY.test(k) && v !== null && v !== undefined && typeof v !== "boolean" ? "[redacted]" : redact(v, seen);
  }
  return out as T;
}
