/**
 * /llms-full.txt (D-125): the full text of every article AI agents may read, newest first, one Markdown file. llmstxt.org
 * names the file; its format is ours: a header (site name, description, what the file holds, where the index is), then
 * one entry per article (lib/seo/markdown.ts llmsFullEntry: `# Title`, its URL, author and dates, the article).
 *
 * Paging: with no page size (the setting is empty) it is one file. With a size, the file is split into pages of at most
 * that many bytes (UTF-8, header included): `/llms-full.txt` is page 1 and `/llms-full.txt?page=N` page N; every page's
 * header says "Page N of M" and names the next page, and the response links it (`Link: <…>; rel="next"`). Articles are
 * never split across pages: one that alone does not fit a page is cut at a paragraph and ends with a link to its full
 * text. Pure.
 */

const encoder = new TextEncoder();
export const byteLength = (s: string) => encoder.encode(s).length;

/** The longest prefix of `s` of at most `max` UTF-8 bytes, never splitting a character. */
function prefixBytes(s: string, max: number): string {
  if (byteLength(s) <= max) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (byteLength(s.slice(0, mid)) <= max) lo = mid;
    else hi = mid - 1;
  }
  const code = s.charCodeAt(lo - 1);
  return s.slice(0, code >= 0xd800 && code <= 0xdbff ? lo - 1 : lo);
}

/** An entry cut to at most `max` bytes: whole paragraphs, an open code fence closed, then a link to the whole article. */
export function truncateEntry(entry: string, max: number, url: string): string {
  const note = `\n\n_Cut to fit this page. The whole article: ${url}_\n`;
  let head = prefixBytes(entry, Math.max(0, max - byteLength(note) - 4));
  const paragraph = head.lastIndexOf("\n\n");
  if (paragraph > 0) head = head.slice(0, paragraph);
  if ((head.match(/^```/gm) ?? []).length % 2) head += "\n```";
  return `${head.trimEnd()}${note}`;
}

export type LlmsFullInput = {
  siteName: string;
  description: string;
  /** Absolute URLs of /llms-full.txt and /llms.txt. */
  fileUrl: string;
  indexUrl: string;
  /** Rendered entries, newest first, with the article's URL (for a cut entry's link). */
  entries: { url: string; text: string }[];
  /** Bytes per page; null = no cap, one page. */
  maxBytes: number | null;
};

const line = (s: string) => s.replace(/\s+/g, " ").trim();

function header(input: LlmsFullInput, page: number, pages: number): string {
  const n = input.entries.length;
  const out = [
    `# ${line(input.siteName)}`,
    "",
    `> ${line(input.description)}`,
    "",
    `The full text of the ${n} article${n === 1 ? "" : "s"} on this site that AI agents may read, newest first, in Markdown. Members-only articles show their free preview only. Cite an article by its URL. Index: ${input.indexUrl}`,
  ];
  if (pages > 1) out.push("", `Page ${page} of ${pages}.${page < pages ? ` Next page: ${input.fileUrl}?page=${page + 1}` : ""}`);
  return `${out.join("\n")}\n`;
}

/** Every page of the file, in order (at least one). */
export function llmsFullPages(input: LlmsFullInput): string[] {
  const entries = input.entries.map((e) => ({ url: e.url, text: `\n${e.text.endsWith("\n") ? e.text : `${e.text}\n`}` }));
  if (input.maxBytes === null) return [header(input, 1, 1) + entries.map((e) => e.text).join("")];
  // Room for the longest header any page can have (the page numbers at their widest), so no page goes over the cap.
  const widest = Math.max(2, entries.length + 1);
  const budget = Math.max(256, input.maxBytes - byteLength(header(input, widest - 1, widest)));
  const pages: string[][] = [];
  let current: string[] = [];
  let size = 0;
  for (const e of entries) {
    const text = byteLength(e.text) > budget ? `\n${truncateEntry(e.text.slice(1), budget - 1, e.url)}` : e.text;
    const bytes = byteLength(text);
    if (current.length && size + bytes > budget) {
      pages.push(current);
      current = [];
      size = 0;
    }
    current.push(text);
    size += bytes;
  }
  if (current.length || !pages.length) pages.push(current);
  return pages.map((p, i) => header(input, i + 1, pages.length) + p.join(""));
}
