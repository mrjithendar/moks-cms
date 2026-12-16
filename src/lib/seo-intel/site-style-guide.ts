import { readSiteText } from "@/config/site-files";
import { log } from "@/lib/log";
import { STYLE_GUIDE } from "./style-guide";

/**
 * KAN-168 (D-388): the style guide the crew and the draft prompts write against, read at run time from the site
 * folder's config/style-guide.md (the site's own repository ships it, like site.json), so each site sounds like itself.
 * One moks-cms image serves any site; nothing site-specific is compiled in for a site that has its own file.
 *
 * A site without the file gets the compiled guide in ./style-guide.ts (the guide moks-cms used before KAN-168), so a
 * site keeps drafting while its repository has not added one; a warning says so once per process.
 */

export const STYLE_GUIDE_FILE = "config/style-guide.md";
const MAX_CHARS = 40_000;
let warned = false;

export function siteStyleGuide(): string {
  let text: string | null = null;
  try {
    text = readSiteText(STYLE_GUIDE_FILE);
  } catch (err) {
    log.warn("site style guide unreadable, using the built-in fallback", { file: STYLE_GUIDE_FILE, err });
  }
  if (text) return text.length > MAX_CHARS ? text.slice(0, MAX_CHARS) : text;
  if (!warned) {
    warned = true;
    log.warn("site has no style guide file, using the built-in fallback", { file: STYLE_GUIDE_FILE });
  }
  return STYLE_GUIDE;
}

/** Where the guide in use comes from: the site's file or the built-in fallback (Settings and the user guide say so). */
export function styleGuideSource(): "site" | "fallback" {
  try {
    return readSiteText(STYLE_GUIDE_FILE) ? "site" : "fallback";
  } catch {
    return "fallback";
  }
}
