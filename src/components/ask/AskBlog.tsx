import { askState, type AskSettings } from "@/lib/seo-agent/ask-settings";
import { AskDock } from "./AskDock";
import { askHiddenOn, type AskClientConfig } from "./types";

/** Only what the widget needs: never the budget, the limits beyond the question length, or anything else server-side. */
export function clientConfig(s: AskSettings): AskClientConfig {
  return { copy: s.copy, audience: s.audience, maxQuestion: s.limits.maxQuestion, conversation: s.conversation };
}

/** Where each inline card lives, to tell whether the sitewide launcher is there to open (an admin may hide it). */
const PLACEMENT_PATH = { home: "/", articles: "/blog/x", search: "/search" } as const;

/**
 * The inline card's settings, or null when it is not shown: unless ASK_BLOG_ENABLED=true, an admin has switched the
 * assistant on and this card is ticked (Admin → Automation & AI → Ask the Blog), nothing is offered. Ask the Blog is
 * offered once per page (D-333): with the sitewide chat on and its corner button shown here, the inline card is
 * dropped. On a path where an admin hid the corner button, the card expands in place. A settings read that fails hides
 * the card rather than failing the page.
 */
export async function askInlineConfig(placement: "home" | "articles"): Promise<AskClientConfig | null> {
  const state = await askState().catch(() => null);
  if (!state?.on || !state.settings.placement[placement]) return null;
  const { sitewide } = state.settings;
  if (sitewide.enabled && !askHiddenOn(PLACEMENT_PATH[placement], sitewide.hideOn)) return null;
  return clientConfig(state.settings);
}

/**
 * How the search page offers Ask the Blog when nothing matches: "opener" opens the corner chat, "inline" expands in
 * place (the corner chat is off or hidden on /search), null = the assistant is off. Not tied to the inline-card ticks.
 */
export async function askForSearch(): Promise<{ config: AskClientConfig; mode: "inline" | "opener" } | null> {
  const state = await askState().catch(() => null);
  if (!state?.on) return null;
  const { sitewide } = state.settings;
  return { config: clientConfig(state.settings), mode: sitewide.enabled && !askHiddenOn(PLACEMENT_PATH.search, sitewide.hideOn) ? "opener" : "inline" };
}

/**
 * Server gate for the sitewide chat (root layout): the corner launcher on every public page, when the assistant is on
 * and Admin → Ask the Blog → "Show the chat on every page" is ticked. Hidden paths are applied in the client
 * (AskDock), because the layout is shared by every route and does not know the path. Saving the settings revalidates
 * the layout.
 */
export async function AskSitewide() {
  const state = await askState().catch(() => null);
  if (!state?.on || !state.settings.sitewide.enabled) return null;
  const { sitewide } = state.settings;
  return <AskDock config={clientConfig(state.settings)} launcher={sitewide.launcher} hideOn={sitewide.hideOn} />;
}
