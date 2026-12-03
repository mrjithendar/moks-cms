import type { Article } from "@/lib/content";
import { isListedArticle } from "./sitemap";

/**
 * What AI agents may be served of an article (D-125): THE one rule behind the Markdown versions (`.md` and
 * `Accept: text/markdown`), /llms-full.txt and llms.txt. A new kind of hidden post (P15's private and
 * password-protected posts) is refused here, and every one of those outputs follows.
 *
 * - null: nothing. Only published articles whose time has come ever get here (the content loader drops drafts,
 *   review, scheduled, archived and trashed posts); of those, a noindex article or one whose canonical is another URL
 *   (isListedArticle, the sitemaps' rule) and a review item shown in local preview are refused.
 * - "preview": a members-only article: its public preview only (lib/members.ts), never the members' part.
 * - "full": the whole article.
 */
export type AgentAccess = "full" | "preview" | null;

export function agentAccess(article: Article): AgentAccess {
  if (article.preview) return null;
  if (!isListedArticle(article)) return null;
  return article.frontmatter.membersOnly ? "preview" : "full";
}
