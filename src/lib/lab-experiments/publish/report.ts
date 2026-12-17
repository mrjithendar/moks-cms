import type { RunVerification } from "./bundle";

/**
 * The downloadable evidence report of one experiment publication (KAN-216 and KAN-215 watermark follow-up, D-433). A
 * single self-contained HTML file: each still is the private `export` copy, which carries the MOKS-Labs mark in its
 * pixels, embedded so the mark survives the download; each clip or recording links its published branded copy. The
 * page itself carries the mark in its header and footer. Sanitised originals are never included, and "Verified by
 * MOKS-Labs" is written only when the run's signed Lab evidence passed its check. Pure: no database, clock or network.
 */

export const REPORT_VERSION = "lab-evidence-report/v1";
/** Most bytes of embedded copies in one report. */
export const REPORT_EMBED_LIMIT = 40 * 1024 * 1024;

export type ReportItem = {
  assetId: string;
  kind: string;
  caption: string;
  altText: string;
  /** The branded copy's own checksum and the private original's. */
  sha256: string;
  masterSha256: string;
  brandVersion: number;
  /** A still: the branded export copy, embedded. */
  embedded?: { contentType: string; bytes: Buffer };
  /** A clip or recording: its published branded copy. */
  url?: string;
};

export type ReportInput = {
  experimentId: string;
  title: string;
  publicationId: string;
  bundleDigest: string;
  generatedAt: string;
  mark: string;
  verification: RunVerification;
  items: readonly ReportItem[];
};

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const EMBEDDABLE = new Set(["image/png", "image/gif", "image/webp", "image/jpeg"]);

/** Report HTML. Throws when a still cannot be embedded safely, so no partial or unbranded report is produced. */
export function evidenceReportHtml(input: ReportInput): string {
  let embedded = 0;
  const figures = input.items.map((it) => {
    const meta = `${esc(it.kind)} · MOKS-Labs branded copy <code>${esc(it.sha256.slice(0, 16))}…</code> · private original <code>${esc(it.masterSha256.slice(0, 16))}…</code> · branding v${it.brandVersion}`;
    if (it.embedded) {
      if (!EMBEDDABLE.has(it.embedded.contentType)) throw new Error(`The ${it.kind} copy is ${it.embedded.contentType}, which a report does not embed.`);
      embedded += it.embedded.bytes.length;
      const src = `data:${it.embedded.contentType};base64,${it.embedded.bytes.toString("base64")}`;
      return `<figure><img src="${src}" alt="${esc(it.altText)}"><figcaption>${esc(it.caption)}<br><small>${meta}</small></figcaption></figure>`;
    }
    if (it.url && /^https:\/\//.test(it.url)) {
      return `<figure><p><a href="${esc(it.url)}" rel="noopener">${esc(it.caption)}</a> (opens the branded ${esc(it.kind)})</p><figcaption><small>${esc(it.altText)}<br>${meta}</small></figcaption></figure>`;
    }
    throw new Error(`The ${it.kind} ${it.assetId} has neither an embedded branded copy nor a public branded link.`);
  });
  if (embedded > REPORT_EMBED_LIMIT) throw new Error(`The report would embed ${embedded} bytes, limit ${REPORT_EMBED_LIMIT}.`);
  const v = input.verification;
  const status = v.signed ? `<p class="badge">Verified by MOKS-Labs</p>` : `<p class="note">Not verified by signed Lab evidence. ${esc(v.note)}</p>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${esc(input.title)}: evidence report</title>
<style>
body{font:16px/1.5 Inter,system-ui,sans-serif;max-width:960px;margin:2rem auto;padding:0 1rem;color:#141414;background:#fff}
@media (prefers-color-scheme:dark){body{color:#f5f5f5;background:#0b0b0b}a{color:#9cc4ff}}
header,footer{display:flex;justify-content:space-between;gap:1rem;font-weight:600;opacity:.8}
figure{margin:2rem 0}img{max-width:100%;height:auto;display:block}small{opacity:.75}
.badge{font-weight:600}.note{opacity:.8}code{font-size:.85em}
</style>
</head>
<body>
<header><span>${esc(input.mark)}</span><span>Evidence report</span></header>
<h1>${esc(input.title)}</h1>
<p>Experiment <code>${esc(input.experimentId)}</code>, publication <code>${esc(input.publicationId)}</code>, bundle <code>${esc(input.bundleDigest.slice(0, 16))}…</code>, ${esc(REPORT_VERSION)}, made ${esc(input.generatedAt)}.</p>
${status}
${figures.length ? figures.join("\n") : "<p>No approved media.</p>"}
<p><small>Every picture and video here is a MOKS-Labs branded copy; the sanitised originals stay private. Source code, raw records and numbers are in the bundle, unmarked.</small></p>
<footer><span>${esc(input.mark)}</span><span>${esc(REPORT_VERSION)}</span></footer>
</body>
</html>
`;
}
