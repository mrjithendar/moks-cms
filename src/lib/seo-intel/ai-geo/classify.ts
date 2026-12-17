import { canonicalPath, pathOfPage } from "../attention/detect";

/**
 * KAN-223 (D-428): what one AI answer says about the site, decided only from what the provider returned (pure, no I/O).
 *
 * - linked_citation: a source the provider RETURNED is on this site. Its URL is made canonical (site origin, path through
 *   the site's redirects, no query, fragment or trailing slash) and duplicates collapse, so www / http / ?utm= / an old
 *   redirected address of one page count once.
 * - unlinked_mention: no returned source is on the site, but the answer names it: the host or an unambiguous name, or an
 *   ambiguous name together with one of its context terms (a name shared with other people or products does not count
 *   alone: "Jithendar" without "Kubernetes" or "jithendar.com" is not this site).
 * - absent: the provider answered and the site is neither cited nor named (also when no AI answer was shown, flagged
 *   `noAnswer`).
 * - unavailable: the provider failed (outage, timeout, refusal). Never counted as absent: an outage is not zero visibility.
 *
 * A site URL that appears only in the answer text, or a manual entry's citation that is not among the sources recorded,
 * is an invented citation: it is rejected (kept in `rejected`) and never counts as a citation.
 */
export const MENTION_TYPES = ["linked_citation", "unlinked_mention", "absent", "unavailable"] as const;
export type MentionType = (typeof MENTION_TYPES)[number];

export type ReturnedSource = { url: string; title?: string | null; domain?: string | null };
export type AmbiguousName = { name: string; context: string[] };
export type BrandConfig = { host: string; origin: string; names: string[]; ambiguous: AmbiguousName[] };
export type Rejected = { url: string; reason: "not_in_returned_sources" | "not_a_url" | "not_on_site" };
export type MentionDetail = { matched: string | null; ambiguous: { name: string; confirmedBy: string | null }[] };
export type Classification = {
  mentionType: MentionType;
  canonicalCitedUrls: string[];
  /** The site's sources as the provider returned them, before canonicalisation. */
  citedUrlsRaw: string[];
  /** Site sources whose page the provider did not give (a grounding redirect naming only the domain). */
  unresolvedSiteSources: number;
  rejected: Rejected[];
  mention: MentionDetail;
  unavailableReason: string | null;
  noAnswer: boolean;
};

const bare = (h: string) => h.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordRe = (t: string) => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(t)}($|[^\\p{L}\\p{N}])`, "iu");

export function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? bare(u.hostname) : "";
  } catch {
    return "";
  }
}
export const onSite = (domain: string, host: string) => !!domain && (domain === bare(host) || domain.endsWith(`.${bare(host)}`));

/** The canonical URL of a page of this site: its origin, the path after the site's redirects, nothing else. */
export function canonicalSiteUrl(url: string, origin: string, redirects: Map<string, string>): string {
  const path = canonicalPath(pathOfPage(url), redirects).path;
  return `${origin.replace(/\/+$/, "")}${path === "/" ? "/" : path}`;
}

const URL_IN_TEXT = /https?:\/\/[^\s<>()"'\]\[]+/gi;

/** Site URLs (http/https) written in a text. */
export function urlsInText(text: string): string[] {
  return [...text.matchAll(URL_IN_TEXT)].map((m) => m[0].replace(/[.,;:!?]+$/, ""));
}

/** The text without its URLs: a URL written in an answer is a (possibly invented) citation, never a mention. */
export const withoutUrls = (text: string) => text.replace(URL_IN_TEXT, " ");

/** Does the text name the site? Unambiguous names alone; an ambiguous one only with one of its context terms. */
export function mentionOf(text: string, b: Pick<BrandConfig, "host" | "names" | "ambiguous">): MentionDetail {
  const terms = [...new Set([bare(b.host), ...b.names].map((n) => n.trim()).filter((n) => n.length >= 3))];
  const matched = terms.find((t) => wordRe(t).test(text)) ?? null;
  const ambiguous = b.ambiguous
    .filter((a) => a.name.trim().length >= 2 && wordRe(a.name.trim()).test(text))
    .map((a) => ({ name: a.name, confirmedBy: a.context.find((c) => c.trim().length >= 2 && wordRe(c.trim()).test(text)) ?? null }));
  return { matched: matched ?? ambiguous.find((a) => a.confirmedBy)?.name ?? null, ambiguous };
}

/**
 * Classify one API answer. `sources` are exactly what the provider returned (cited, or consulted when it cited none);
 * `error` is the stored error (null when it answered; "no_ai_overview" when Google showed no AI Overview).
 */
export function classifyAnswer(input: { text: string; sources: ReturnedSource[]; error: string | null; brand: BrandConfig; redirects: Map<string, string>; noAnswerCode?: string }): Classification {
  const { brand, redirects } = input;
  const noAnswer = !!input.noAnswerCode && input.error === input.noAnswerCode;
  const empty: Classification = { mentionType: "absent", canonicalCitedUrls: [], citedUrlsRaw: [], unresolvedSiteSources: 0, rejected: [], mention: { matched: null, ambiguous: [] }, unavailableReason: null, noAnswer };
  if (input.error && !noAnswer) return { ...empty, mentionType: "unavailable", unavailableReason: input.error.slice(0, 300) };
  if (noAnswer) return empty;
  const canonical: string[] = [];
  const raw: string[] = [];
  let unresolved = 0;
  for (const s of input.sources) {
    const urlHost = hostOf(s.url);
    const domain = s.domain ? bare(s.domain) : urlHost;
    if (!onSite(domain, brand.host)) continue;
    raw.push(s.url);
    if (!onSite(urlHost, brand.host)) {
      unresolved++; // e.g. a grounding redirect whose title carries the domain: cited, but the page is not known
      continue;
    }
    const c = canonicalSiteUrl(s.url, brand.origin, redirects);
    if (!canonical.includes(c)) canonical.push(c);
  }
  // A site URL written in the answer but not returned as a source is not a citation.
  const returned = new Set(canonical);
  const rejected: Rejected[] = [];
  for (const u of urlsInText(input.text)) {
    if (!onSite(hostOf(u), brand.host)) continue;
    const c = canonicalSiteUrl(u, brand.origin, redirects);
    if (!returned.has(c) && !rejected.some((r) => r.url === u)) rejected.push({ url: u, reason: "not_in_returned_sources" });
  }
  const mention = mentionOf(withoutUrls(input.text), brand);
  const linked = canonical.length > 0 || unresolved > 0;
  return { ...empty, mentionType: linked ? "linked_citation" : mention.matched ? "unlinked_mention" : "absent", canonicalCitedUrls: canonical, citedUrlsRaw: raw, unresolvedSiteSources: unresolved, rejected, mention };
}

/** A manual observation as an editor enters it (what they saw in the assistant's own interface). */
export type ManualInput = {
  provider: string;
  model?: string | null;
  observedOn: string;
  mentionType: MentionType;
  /** Every source the assistant showed, one URL each. */
  sources: string[];
  /** The site's URLs among them that the editor counts as citations. */
  citedUrls: string[];
  answerExcerpt?: string | null;
  unavailableReason?: string | null;
  /** How and where it was observed (required). */
  evidence: string;
};

export type ManualCheck = { ok: true; canonicalCitedUrls: string[]; mention: MentionDetail } | { ok: false; errors: string[]; rejected: Rejected[] };

/**
 * Checks a manual observation before it is stored for review: the date is real and not in the future, a citation is one
 * of the sources recorded and on this site (anything else is an invented citation and the entry is refused), a mention is
 * backed by the excerpt, "absent" has no site source, "unavailable" says why.
 */
export function checkManualObservation(m: ManualInput, brand: BrandConfig, redirects: Map<string, string>, today: string): ManualCheck {
  const errors: string[] = [];
  const rejected: Rejected[] = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(m.observedOn) || Number.isNaN(Date.parse(`${m.observedOn}T00:00:00Z`))) errors.push("Give the date it was observed (YYYY-MM-DD).");
  else if (m.observedOn > today) errors.push("The observation date is in the future.");
  if (m.evidence.trim().length < 10) errors.push("Say how and where it was observed (at least 10 characters).");
  const sourceSet = new Set<string>();
  const siteSources: string[] = [];
  for (const s of m.sources) {
    if (!hostOf(s)) {
      rejected.push({ url: s, reason: "not_a_url" });
      continue;
    }
    if (onSite(hostOf(s), brand.host)) {
      const c = canonicalSiteUrl(s, brand.origin, redirects);
      sourceSet.add(c);
      siteSources.push(c);
    }
  }
  const canonical: string[] = [];
  for (const u of m.citedUrls) {
    if (!hostOf(u)) rejected.push({ url: u, reason: "not_a_url" });
    else if (!onSite(hostOf(u), brand.host)) rejected.push({ url: u, reason: "not_on_site" });
    else {
      const c = canonicalSiteUrl(u, brand.origin, redirects);
      if (!sourceSet.has(c)) rejected.push({ url: u, reason: "not_in_returned_sources" });
      else if (!canonical.includes(c)) canonical.push(c);
    }
  }
  const badSources = rejected.filter((r) => !m.citedUrls.includes(r.url));
  const badCitations = rejected.filter((r) => m.citedUrls.includes(r.url));
  if (badSources.length) errors.push(`Sources must be http(s) URLs: ${badSources.map((r) => r.url).join(", ")}.`);
  if (badCitations.length) errors.push(`Citations refused: ${badCitations.map((r) => `${r.url} (${r.reason.replace(/_/g, " ")})`).join(", ")}. A citation must be one of the sources the assistant showed, on this site.`);
  const mention = mentionOf(withoutUrls(m.answerExcerpt ?? ""), brand);
  switch (m.mentionType) {
    case "linked_citation":
      if (!canonical.length) errors.push("A linked citation needs at least one of the site's URLs among the sources shown.");
      break;
    case "unlinked_mention":
      if (!mention.matched) errors.push("An unlinked mention needs the answer's words naming the site (an ambiguous name needs one of its context terms).");
      if (siteSources.length) errors.push("A source on this site was shown: record it as a linked citation.");
      break;
    case "absent":
      if (siteSources.length || m.citedUrls.length) errors.push("A source on this site was shown: this is not absent.");
      break;
    case "unavailable":
      if (!(m.unavailableReason ?? "").trim()) errors.push("Say why the assistant was unavailable.");
      if (m.citedUrls.length) errors.push("An unavailable answer has no citations.");
      break;
  }
  return errors.length ? { ok: false, errors, rejected } : { ok: true, canonicalCitedUrls: canonical, mention };
}
