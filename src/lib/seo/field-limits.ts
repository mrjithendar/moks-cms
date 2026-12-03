/**
 * Character limits of a post's search fields, as the post editor (admin/posts/PostEditor.tsx) counts them and the
 * content schema (lib/content/schema.ts) checks them. The editor and the bulk SEO view (admin/posts/seo) both read
 * these, so their counters always agree. Plain values: safe to import in client components.
 */

/** SEO title: the field's limit. Empty uses the post title. */
export const SEO_TITLE_MAX = 110;

/** Summary and meta description: the editor's "50–160". */
export const DESCRIPTION_LENGTH = { min: 50, max: 160 } as const;

const length = (value: string | null | undefined) => (value ?? "").length;

/** The counter under the SEO title field. */
export const seoTitleCount = (value: string | null | undefined) => `${length(value)} characters`;

/** The counter under the meta description field. */
export const metaDescriptionCount = (value: string | null | undefined) =>
  `${length(value)}/${DESCRIPTION_LENGTH.max} (${DESCRIPTION_LENGTH.min}–${DESCRIPTION_LENGTH.max})`;

/** The counter under the summary field. */
export const summaryCount = (value: string | null | undefined) => `${length(value)}/${DESCRIPTION_LENGTH.max} (at least ${DESCRIPTION_LENGTH.min})`;

/** Focus keyphrase (D-134): a few words to check the post against, not a list. A technical bound, not an SEO rule. */
export const FOCUS_KEYPHRASE_MAX = 100;
