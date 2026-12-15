import { getLlmStatus, type AgentLlmStatus } from "@/lib/seo-agent/client";

/**
 * The SEO agent's GET /llm-status for the admin's budget banner (components/seo/LlmBudgetBanner), shared by every
 * page and kept for a minute per process. Each answer costs the agent five LiteLLM requests in a row, and every page
 * of the Calendar, SEO and AI groups (and every preload of one) used to ask again and wait for it, so pages took
 * seconds and the agent and LiteLLM were kept busy by the admin's own navigation.
 *
 * - A fresh answer (under FRESH_MS old) is returned at once.
 * - An older one is returned at once too, and one refresh starts in the background.
 * - With no answer yet, the caller waits for the one refresh at most `waitMs`, then gets null (no banner).
 * Failures are kept as null for the same minute, so an agent that does not answer is not asked again on every page.
 * LiteLLM itself writes spend in batches up to a minute late, so a minute-old answer says no less than a new one.
 */
export const LLM_STATUS_FRESH_MS = 60_000;

type Loader = () => Promise<AgentLlmStatus>;
type State = { value: AgentLlmStatus | null; at: number } | null;

const g = globalThis as unknown as { __llmStatusCache?: State; __llmStatusRefresh?: Promise<AgentLlmStatus | null> | null };

function refresh(load: Loader, now: () => number): Promise<AgentLlmStatus | null> {
  if (g.__llmStatusRefresh) return g.__llmStatusRefresh;
  const p = load()
    .then(
      (s) => s,
      () => null,
    )
    .then((value) => {
      g.__llmStatusCache = { value, at: now() };
      return value;
    })
    .finally(() => {
      g.__llmStatusRefresh = null;
    });
  g.__llmStatusRefresh = p;
  return p;
}

export async function cachedLlmStatus(opts: { waitMs?: number; load?: Loader; now?: () => number } = {}): Promise<AgentLlmStatus | null> {
  const now = opts.now ?? Date.now;
  const load = opts.load ?? (() => getLlmStatus());
  const cached = g.__llmStatusCache;
  if (cached) {
    if (now() - cached.at >= LLM_STATUS_FRESH_MS) void refresh(load, now);
    return cached.value;
  }
  const waitMs = opts.waitMs ?? 1_500;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), waitMs);
  });
  try {
    return await Promise.race([refresh(load, now), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Tests: forget the kept answer and any refresh in progress. */
export function clearLlmStatusCache() {
  g.__llmStatusCache = null;
  g.__llmStatusRefresh = null;
}
