import { createHash } from "node:crypto";
import { articleFacts, auditScore, runArticleRules, type AuditInput, type Finding, type Heading, type RuleContext } from "./article-rules";

/**
 * Content audit of one article (pure: no I/O), run on the server after publishing. Checks structure and on-page
 * signals that matter to readers and search engines. The rules themselves live in article-rules.ts (D-134), shared
 * with the editor's live SEO analysis; this audit runs their `audit` scope, so its findings and score are what they
 * were before the move. Word count and keyword density are deliberately NOT scored: they are not ranking factors.
 */
export type { AuditInput, Finding, Heading } from "./article-rules";
export { headingsOf, imagesOf, linksOf, OUTDATED_PATTERNS } from "./article-rules";

export type AuditResult = { score: number; findings: Finding[]; headings: Heading[]; internalLinks: string[]; externalLinks: string[]; codeBlocks: number; images: { src: string; alt: string }[]; contentHash: string };

export function auditArticle(a: AuditInput, ctx: RuleContext = {}): AuditResult {
  const facts = articleFacts(a);
  const findings = runArticleRules(facts, ctx, "audit");
  const contentHash = createHash("sha256").update(JSON.stringify([a.title, a.description, a.seoTitle, a.seoDescription, a.body])).digest("hex").slice(0, 32);
  return { score: auditScore(findings), findings, headings: facts.headings, internalLinks: facts.internalLinks, externalLinks: facts.externalLinks, codeBlocks: facts.codeBlocks, images: facts.images, contentHash };
}
