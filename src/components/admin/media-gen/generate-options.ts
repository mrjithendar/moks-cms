/**
 * What the post and page editors know about generation (lib/media-gen/options.ts generationOptions, and the editor's
 * own fields). D-147: the editors offer exactly a one-click featured image, an article image and an infographic; video
 * and every other option stay in Media → Generate.
 */
export type GenerateOptions = {
  enabled: boolean;
  reason?: string;
  /** The saved post being edited: the job is linked to it. */
  postId?: string | null;
  /** The saved static page being edited (D-143): the job is linked to it. */
  pageSlug?: string | null;
  /** The article's category and tags, for the featured image's prompt (lib/media-gen/simple.ts defaultPrompt). */
  topics?: string[];
  /** The article's section headings (sectionHeadings). Not part of a prompt since D-146. */
  sections?: string[];
  /**
   * Infographics (GenerateInfographicDialog, D-141): drawn by the site, so they need media storage only; `draft` says
   * whether a text model can draft the content (the Visual crew or LiteLLM). Absent: not offered.
   */
  infographic?: { enabled: boolean; reason?: string; draft: boolean };
  /** The article's or page's current Markdown, for drafting an infographic from it. */
  body?: string;
};
