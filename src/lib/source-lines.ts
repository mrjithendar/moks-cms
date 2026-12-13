import type { Source } from "@/db/schema";

/**
 * The post editor's Sources box: one "Title | URL | Publisher" line per source; the publisher is optional (D-188).
 * Titles often carry a "|" themselves ("What is Terraform | Terraform | HashiCorp Developer"), so a line is split at
 * its URL (the first part after the title that starts with http(s)://), not at the first "|". Before, the second part
 * of such a title was read as the URL and saving refused the post: "sources.0.url: Invalid URL".
 */
export const sourcesToText = (s: Source[]) => s.map((x) => `${x.title} | ${x.url} | ${x.publisher ?? ""}`).join("\n");

const URLISH = /^https?:\/\//i;

export function textToSources(t: string): Source[] {
  return t
    .split("\n")
    .map((l) => l.split("|").map((p) => p.trim()))
    .filter((p) => p.length >= 2 && p[0])
    .map((p) => {
      const at = p.findIndex((x, i) => i > 0 && URLISH.test(x));
      if (at < 0) return { title: p[0]!, url: p[1]!, publisher: p[2] ?? "" };
      return { title: p.slice(0, at).join(" | "), url: p[at]!, publisher: p.slice(at + 1).filter(Boolean).join(" | ") };
    });
}
