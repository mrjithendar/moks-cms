/**
 * The extra robots.txt rules an admin may add (Settings → Editorial calendar → Robots.txt & AI crawlers, D-124), read line by
 * line, and the matching rules robots.txt readers apply. Pure and dependency-free: the settings form runs it in the
 * browser for its live preview and errors; the save, /robots.txt and the technical audit run it on the server
 * (lib/seo/robots.ts builds the file from it).
 *
 * Accepted: User-agent, Allow, Disallow and Crawl-delay lines (field names in any case), # comments and blank lines.
 * Anything else is an error that names its line; the save refuses the field until it is fixed. Sitemap lines are
 * written by the site itself (lib/seo/robots.ts ROBOTS_SITEMAPS), so they are refused here too.
 */

/** Longest field the admin may save (the same cap as the other text settings; a technical limit, not a policy). */
export const EXTRA_RULES_MAX_CHARS = 10_000;

export type RuleKey = "Allow" | "Disallow" | "Crawl-delay";
/** One rule line. `line` is its 1-based line number in the field. */
export type ExtraRule = { key: RuleKey; value: string; line: number };
/** User-agent lines in a row, then their rules (RFC 9309: blank lines and comments do not end a group). */
export type ExtraGroup = { agents: { name: string; line: number }[]; rules: ExtraRule[] };
/** `line` 0: the field as a whole. */
export type RuleProblem = { line: number; message: string };

const FIELDS: Record<string, RuleKey | "User-agent"> = { "user-agent": "User-agent", allow: "Allow", disallow: "Disallow", "crawl-delay": "Crawl-delay" };
/** A product token as robots.txt names a crawler (RFC 9309: letters, "_" and "-"; digits and "." seen in the wild), or "*". */
const AGENT = /^(\*|[A-Za-z0-9][A-Za-z0-9._-]{0,99})$/;
/** A path pattern: starts with "/" (or "*"), no whitespace. */
const PATH = /^[/*]\S{0,499}$/;
const SECONDS = /^\d{1,5}(\.\d{1,3})?$/;

/** The field split into groups, and every problem with its line number. Invalid lines are left out of the groups. */
export function parseExtraRules(text: string): { groups: ExtraGroup[]; errors: RuleProblem[] } {
  const errors: RuleProblem[] = [];
  const groups: ExtraGroup[] = [];
  const src = text.replace(/\r\n?/g, "\n");
  if (src.length > EXTRA_RULES_MAX_CHARS) errors.push({ line: 0, message: `The extra rules are longer than ${EXTRA_RULES_MAX_CHARS.toLocaleString("en")} characters.` });
  let current: ExtraGroup | null = null;
  let lastWasAgent = false;
  /** Groups with a rule line that had an error: "no rules after it" would only repeat that error. */
  const tried = new Set<ExtraGroup>();
  const fail = (line: number, message: string) => {
    errors.push({ line, message });
    if (current) tried.add(current);
  };
  src.split("\n").forEach((raw, i) => {
    const n = i + 1;
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) return;
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) {
      fail(n, `Line ${n}: write “Field: value”, for example “Disallow: /drafts/”.`);
      return;
    }
    const field = FIELDS[m[1]!.toLowerCase()];
    const value = m[2]!.trim();
    if (!field) {
      fail(n, m[1]!.toLowerCase() === "sitemap" ? `Line ${n}: Sitemap lines are added by the site; remove this one.` : `Line ${n}: “${m[1]}” is not allowed here. Use only User-agent, Allow, Disallow and Crawl-delay.`);
      return;
    }
    if (field === "User-agent") {
      if (!AGENT.test(value)) {
        errors.push({ line: n, message: `Line ${n}: “${value}” is not a crawler name (letters, digits, “.”, “_” and “-”, or * for every crawler).` });
        return;
      }
      if (!current || !lastWasAgent) groups.push((current = { agents: [], rules: [] }));
      current.agents.push({ name: value, line: n });
      lastWasAgent = true;
      return;
    }
    lastWasAgent = false;
    if (!current) {
      fail(n, `Line ${n}: ${field} must come after a User-agent line that names the crawlers it is for.`);
      return;
    }
    if (field === "Crawl-delay") {
      if (!SECONDS.test(value)) fail(n, `Line ${n}: Crawl-delay is a number of seconds, for example 10.`);
      else if (current.rules.some((r) => r.key === "Crawl-delay")) fail(n, `Line ${n}: these crawlers already have a Crawl-delay.`);
      else current.rules.push({ key: field, value, line: n });
      return;
    }
    // An empty Disallow allows everything (it changes nothing); an empty Allow means nothing.
    if (value === "" && field === "Disallow") current.rules.push({ key: field, value, line: n });
    else if (!PATH.test(value)) fail(n, `Line ${n}: ${field} needs a path that starts with /, for example /drafts/, without spaces.`);
    else current.rules.push({ key: field, value, line: n });
  });
  for (const g of groups) {
    if (!g.rules.length && !tried.has(g)) errors.push({ line: g.agents[0]!.line, message: `Line ${g.agents[0]!.line}: User-agent ${g.agents.map((a) => a.name).join(", ")} has no Allow, Disallow or Crawl-delay line after it.` });
  }
  return { groups: groups.filter((g) => g.rules.length), errors: errors.sort((a, b) => a.line - b.line) };
}

/** Google's matching (RFC 9309): a rule matches a path that starts with it; "*" is any run of characters, a final "$" ends the path. */
export function ruleMatches(pattern: string, path: string): boolean {
  if (!pattern) return false;
  const re = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$")}`);
  return re.test(path);
}

/** Google's precedence: the longest matching rule wins, Allow on a tie; no matching rule allows. */
export function rulesAllow(rules: readonly { key: string; value: string }[], path: string): boolean {
  let best: { allow: boolean; len: number } | null = null;
  for (const r of rules) {
    if ((r.key !== "Allow" && r.key !== "Disallow") || !ruleMatches(r.value, path)) continue;
    const allow = r.key === "Allow";
    if (!best || r.value.length > best.len || (r.value.length === best.len && allow)) best = { allow, len: r.value.length };
  }
  return best ? best.allow : true;
}
