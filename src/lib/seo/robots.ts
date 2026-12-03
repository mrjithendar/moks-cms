import { siteUrl } from "@/config/site";
import { AI_CRAWLERS, aiCrawlerAllowed, aiCrawlerByToken, aiCrawlerExceptions, aiCrawlerPolicy, type AiCrawler, type AiCrawlerPolicy } from "./ai-crawlers";
import { aiCrawlerContentSignal, CONTENT_SIGNALS_POLICY, contentSignalFor, contentSignalValue, type ContentSignal } from "./content-signals";
import { parseExtraRules, rulesAllow, type ExtraRule, type RuleKey, type RuleProblem } from "./robots-rules";

/**
 * Production: everything crawlable except API endpoints (not pages). Other workloads' path routes (/argocd, /grafana,
 * /vault, …) are not listed: naming them here only advertised them, and Cloudflare Access now answers crawlers there
 * with a login redirect or 403 (miniKube istio/edge, cloudflare.access);
 * private pages are protected by login and carry noindex. Other hosts/environments: crawlable but
 * every response sends `X-Robots-Tag: noindex` (src/proxy.ts) — a Disallow would hide that noindex
 * from crawlers and could leave bare URLs indexed. No sitemap is advertised there, and the admin's settings do not
 * apply there.
 *
 * AI crawlers get one explicit group each (lib/seo/ai-crawlers.ts; policy from site.json `aiCrawlers`, overridden in
 * Settings → Search & SEO → Robots.txt & AI crawlers, D-124). A crawler obeys only its own group when one names it, so
 * an allowed crawler repeats the `*` rules.
 *
 * Extra rules from the same settings (lib/seo/robots-rules.ts) are merged so that every crawler still has exactly one
 * group: rules for `*` join the `*` group and every allowed crawler's group (so they apply to everyone, also to a
 * crawler that has its own group); rules for an AI crawler join its group (a blocked one takes no Allow); rules for any
 * other crawler make a group that starts from the `*` rules. Pure: the settings form's live preview calls
 * buildRobotsTxt() with the same inputs as the route, so the preview is the served file.
 *
 * Content-Signal lines (D-125, lib/seo/content-signals.ts; Settings → Search & SEO → Content for AI agents): when on,
 * the Content Signals Policy opens the file and every group that may crawl gets one `Content-Signal:` line after its
 * User-agent line, derived from the same policy. When off the file is exactly what it was before.
 */

/** The sitemaps production robots.txt advertises, in this order (paths on the site's origin). A new sitemap goes here. */
export const ROBOTS_SITEMAPS: readonly string[] = ["/sitemap.xml", "/news-sitemap.xml"];

/** Outside production: crawlable, no sitemaps, no settings (see above). */
export const NON_PRODUCTION_ROBOTS = "User-agent: *\nAllow: /\n";

/**
 * Search engine crawlers whose loss of the whole site or of a sitemap needs the explicit confirmation (besides `*`,
 * which every other crawler follows). Checked only when the extra rules give one of them its own group.
 */
export const GUARDED_CRAWLERS: readonly string[] = ["Googlebot", "Bingbot", "Applebot", "DuckDuckBot", "YandexBot"];

export type RobotsInput = {
  indexable: boolean;
  /** The site's origin, no trailing slash (the route: config/site siteUrl()). */
  origin: string;
  policy: AiCrawlerPolicy;
  /** The admin's extra rules (lib/seo/robots-rules.ts). Invalid lines are left out; the save refuses them anyway. */
  extraRules?: string;
  sitemaps?: readonly string[];
  /** Content-Signal lines and the Content Signals Policy (D-125). Off (the default) leaves the file unchanged. */
  contentSignals?: boolean;
};

type Rule = { key: RuleKey; value: string };
export type RobotsGroup = { agents: string[]; rules: Rule[] };
/** The production file as groups, before it is written out. */
export type RobotsPlan = { star: RobotsGroup; ai: (RobotsGroup & { crawler: AiCrawler; allowed: boolean })[]; others: RobotsGroup[]; policy: AiCrawlerPolicy; sitemaps: readonly string[] };

const ALLOW_ALL: Rule = { key: "Allow", value: "/" };
const BLOCK_ALL: Rule = { key: "Disallow", value: "/" };
/** The `*` group's own rules, which every crawler with a group of its own repeats. */
const BASE: Rule[] = [ALLOW_ALL, { key: "Disallow", value: "/api/" }];
const same = (a: Rule, b: Rule) => a.key === b.key && a.value === b.value;

/**
 * One group's rules: `base`, then each set of extra rules in order, without duplicates or empty Disallows; one
 * Crawl-delay at the end (the last set that has one wins). The generated "Allow: /" is dropped when the group
 * disallows "/": the two tie, and on a tie Allow wins (Google, RFC 9309), so it would cancel the block.
 */
function mergeRules(base: Rule[], ...extra: ExtraRule[][]): Rule[] {
  const out: Rule[] = [];
  for (const r of [...base, ...extra.flat()]) {
    if (r.key === "Crawl-delay" || (r.key === "Disallow" && r.value === "")) continue;
    if (!out.some((o) => same(o, r))) out.push({ key: r.key, value: r.value });
  }
  const extraAllowsAll = extra.flat().some((r) => same(r, ALLOW_ALL));
  const rules = out.some((r) => same(r, BLOCK_ALL)) && !extraAllowsAll ? out.filter((r) => !same(r, ALLOW_ALL)) : out;
  const delay = [...extra].reverse().map((set) => set.find((r) => r.key === "Crawl-delay")).find(Boolean);
  return delay ? [...rules, { key: delay.key, value: delay.value }] : rules;
}

/** The production file's groups for these inputs. */
export function robotsPlan(input: Omit<RobotsInput, "indexable" | "origin">): RobotsPlan {
  const { groups } = parseExtraRules(input.extraRules ?? "");
  const rulesFor = (pred: (name: string) => boolean) => groups.filter((g) => g.agents.some((a) => pred(a.name))).flatMap((g) => g.rules);
  const star = rulesFor((n) => n === "*");
  const own = (name: string) => rulesFor((n) => n.toLowerCase() === name.toLowerCase());
  const ai = AI_CRAWLERS.map((c) => {
    const allowed = aiCrawlerAllowed(c, input.policy);
    // The policy wins: a blocked crawler takes no Allow, and the `*` rules (which may allow paths) are not repeated.
    const rules = allowed ? mergeRules(BASE, star, own(c.token)) : mergeRules([BLOCK_ALL], own(c.token).filter((r) => r.key !== "Allow"));
    return { crawler: c, allowed, agents: [c.token], rules };
  });
  const names: string[] = [];
  for (const g of groups) for (const a of g.agents) if (a.name !== "*" && !aiCrawlerByToken(a.name) && !names.some((n) => n.toLowerCase() === a.name.toLowerCase())) names.push(a.name);
  return {
    star: { agents: ["*"], rules: mergeRules(BASE, star) },
    ai,
    others: names.map((name) => ({ agents: [name], rules: mergeRules(BASE, star, own(name)) })),
    policy: input.policy,
    sitemaps: input.sitemaps ?? ROBOTS_SITEMAPS,
  };
}

const groupLines = (g: RobotsGroup, signal: ContentSignal | null = null) => [
  ...g.agents.map((a) => `User-agent: ${a}`),
  ...(signal ? [`Content-Signal: ${contentSignalValue(signal)}`] : []),
  ...g.rules.map((r) => `${r.key}: ${r.value}`),
  "",
];
const word = (d: string) => (d === "allow" ? "allowed" : "blocked");

/** The robots.txt the route serves for these inputs; the settings preview shows exactly this. */
export function buildRobotsTxt(input: RobotsInput): string {
  if (!input.indexable) return NON_PRODUCTION_ROBOTS;
  const plan = robotsPlan(input);
  const { policy } = plan;
  const exceptions = aiCrawlerExceptions(policy);
  const origin = input.origin.replace(/\/+$/, "");
  const signals = input.contentSignals === true;
  return [
    ...(signals ? CONTENT_SIGNALS_POLICY : []),
    ...groupLines(plan.star, signals ? contentSignalFor(policy, plan.star.rules) : null),
    `# AI crawlers: answer engines ${word(policy.search)}, model training ${word(policy.training)}.${exceptions.length ? ` Exceptions: ${exceptions.map((c) => `${c.token} ${word(policy.overrides![c.token]!)}`).join(", ")}.` : ""}`,
    ...plan.ai.flatMap((g) => groupLines(g, signals ? aiCrawlerContentSignal(g.crawler, policy, g.rules) : null)),
    ...(plan.others.length ? ["# Other crawlers", ...plan.others.flatMap((g) => groupLines(g, signals ? contentSignalFor(policy, g.rules) : null))] : []),
    ...plan.sitemaps.map((p) => `Sitemap: ${origin}${p}`),
    "",
  ].join("\n");
}

/** robots.txt with this server's origin. `policy` defaults to site.json's; the route passes the effective settings (lib/seo/robots-settings.ts). */
export function robotsTxt(indexable: boolean, policy: AiCrawlerPolicy = aiCrawlerPolicy(), extraRules = ""): string {
  return buildRobotsTxt({ indexable, origin: siteUrl(), policy, extraRules });
}

// --- Checking what an admin is about to save ------------------------------------------------------------------------

/** A rule that keeps a search engine (or every crawler) from the whole site or from a sitemap. */
export type RobotsBlocking = { agent: string; path: string; kind: "site" | "sitemap" };
export type RobotsCheck = { errors: RuleProblem[]; blocking: RobotsBlocking[] };

export const blockingKey = (b: RobotsBlocking) => `${b.agent.toLowerCase()} ${b.path}`;

export function blockingMessage(b: RobotsBlocking): string {
  const who = b.agent === "*" ? "every crawler" : b.agent;
  return b.kind === "site" ? `Blocks ${who} from the whole site (${b.path}).` : `Blocks ${who} from the sitemap ${b.path}.`;
}

/**
 * Errors (with line numbers) and the blocks that need the explicit confirmation: "/" or a sitemap disallowed for `*`,
 * or for a search engine crawler (GUARDED_CRAWLERS) the extra rules give its own group. Evaluated on the merged groups
 * the file will have, so a rule's effect is judged after the merge, as crawlers will read it.
 */
export function checkRobotsSettings(input: Omit<RobotsInput, "indexable" | "origin">): RobotsCheck {
  const { groups, errors } = parseExtraRules(input.extraRules ?? "");
  for (const g of groups) {
    for (const a of g.agents) {
      const c = aiCrawlerByToken(a.name);
      const allow = g.rules.find((r) => r.key === "Allow");
      if (c && allow && !aiCrawlerAllowed(c, input.policy)) {
        errors.push({ line: allow.line, message: `Line ${allow.line}: ${c.token} is blocked by the AI crawler policy above, so an Allow for it would contradict the policy. Allow it there (an exception) instead.` });
      }
    }
  }
  const plan = robotsPlan(input);
  const blocking: RobotsBlocking[] = [];
  const check = (agent: string, g: RobotsGroup) => {
    if (!rulesAllow(g.rules, "/")) blocking.push({ agent, path: "/", kind: "site" });
    for (const p of plan.sitemaps) if (!rulesAllow(g.rules, p)) blocking.push({ agent, path: p, kind: "sitemap" });
  };
  check("*", plan.star);
  for (const name of GUARDED_CRAWLERS) {
    const g = plan.others.find((o) => o.agents[0]!.toLowerCase() === name.toLowerCase());
    if (g) check(name, g);
  }
  return { errors: errors.sort((a, b) => a.line - b.line), blocking };
}
