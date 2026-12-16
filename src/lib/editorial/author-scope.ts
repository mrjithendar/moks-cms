import type { EvidenceItem } from "./quality/types";

/**
 * KAN-168 (D-388): the scope check of an approved experience, pure (claims.ts runs it, and claims.ts is also read by
 * pages, so it must not load the database). An experience at one organisation is no evidence for a claim that says
 * the same thing happened at another.
 */

// "at Acme", "At S&P Global", "at our Contoso office": a capitalised name after "at". Only "at": "for Kubernetes" or
// "with Terraform" name tools, not where it happened.
const AT_ORG = /\b[Aa]t\s+(?:our\s+|my\s+|the\s+)?((?:[A-Z][A-Za-z0-9&'.-]*)(?:\s+(?:&|[A-Z][A-Za-z0-9&'.-]*)){0,3})/g;
const NOT_ORG = new Set(
  "I A An The This That These Those Once First Last Least Most Some Any All Each Every Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April May June July August September October November December Q1 Q2 Q3 Q4".split(" "),
);

/** The organisations a sentence says something happened at ("at Acme Corp"). */
export function organisationsNamed(text: string): string[] {
  const out: string[] = [];
  for (const m of (text || "").matchAll(AT_ORG)) {
    const name = m[1]!.replace(/[.,;:]+$/, "").trim();
    const first = name.split(/\s+/)[0]!;
    if (!name || NOT_ORG.has(first)) continue;
    out.push(name);
  }
  return out;
}

const orgTokens = (s: string) => new Set([...s.toLowerCase().matchAll(/[a-z0-9&]+/g)].map((m) => m[0]).filter((w) => w.length >= 2 && w !== "inc" && w !== "ltd" && w !== "corp" && w !== "llc"));

/**
 * True when the claim says it happened at an organisation the experience did not: the experience then does not support
 * it (an experience at one company is no evidence for a claim about another). Only evidence that carries a scope (an
 * approved experience) is checked; any other item never conflicts.
 */
export function scopeConflict(claim: string, item: Pick<EvidenceItem, "scope" | "text">): boolean {
  if (item.scope === undefined) return false;
  const named = organisationsNamed(claim);
  if (!named.length) return false;
  const where = orgTokens(`${item.scope} ${item.text}`);
  return named.some((org) => ![...orgTokens(org)].some((w) => where.has(w)));
}
