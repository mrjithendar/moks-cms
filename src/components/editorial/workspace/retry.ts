/**
 * Which failed records a retry applies to, and the one existing route that retries each (D-305). Shared by
 * Run Automation → Retry Eligible Failed Workflows and the list's bulk Retry. Each call goes through the same route a
 * row's own button uses, so its checks (rate limits, Git articles never rewritten, approval) still apply.
 *
 * - research or writing failed: generate the draft again (POST /api/admin/seo/calendar/{id}/draft);
 * - images failed: ask for the images again (POST /api/admin/editorial/items/{id} retry_images);
 * - the topic's validation run errored: validate it again (POST /api/admin/editorial/topics/{id} validate).
 * Failed checks and a failed publication are not retried here: checks need a person's fix, and the publisher retries
 * a failed publication on its own.
 */
export type RetryTarget = { key: string; title: string; calendarId: string | null; topicId: string | null; stage: string; pipelineState: string | null };
export type RetryCall = { url: string; body?: unknown; method?: "POST" | "PATCH"; okText?: string };

export function retryCallOf(r: RetryTarget): RetryCall | null {
  if (r.calendarId && (r.pipelineState === "research_failed" || r.pipelineState === "generation_failed")) return { url: `/api/admin/seo/calendar/${r.calendarId}/draft`, okText: "Started." };
  if (r.calendarId && r.pipelineState === "image_generation_failed") return { url: `/api/admin/editorial/items/${r.calendarId}`, body: { action: "retry_images" }, okText: "Started." };
  if (!r.calendarId && r.topicId && r.stage === "failed") return { url: `/api/admin/editorial/topics/${r.topicId}`, body: { action: "validate" }, okText: "Started." };
  return null;
}

export type ItemResult = { title: string; ok: boolean; text: string };

/** One request after another (the routes' rate limits), stopping at a 429 so the rest are reported as not done. */
export async function runEach<T extends { title: string }>(items: T[], call: (item: T) => RetryCall | null): Promise<ItemResult[]> {
  const out: ItemResult[] = [];
  let limited = false;
  for (const item of items) {
    const c = call(item);
    if (!c) {
      out.push({ title: item.title, ok: false, text: "Skipped: this action does not apply to it." });
      continue;
    }
    if (limited) {
      out.push({ title: item.title, ok: false, text: "Not done: too many requests. Try again in a few minutes." });
      continue;
    }
    try {
      const res = await fetch(c.url, { method: c.method ?? "POST", headers: { "Content-Type": "application/json" }, body: c.body === undefined ? undefined : JSON.stringify(c.body) });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (res.status === 429) limited = true;
      out.push({ title: item.title, ok: res.ok, text: res.ok ? (c.okText ?? "Done.") : (data.error ?? `HTTP ${res.status}`) });
    } catch {
      out.push({ title: item.title, ok: false, text: "Network error." });
    }
  }
  return out;
}
