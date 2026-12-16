import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const metrics = await import("@/lib/metrics");
const pipeline = await import("@/lib/editorial/pipeline");
const cal = await import("@/lib/seo-intel/calendar");
const { endpointOf } = await import("@/lib/editorial/x-api");

let db: Db;
beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
});
afterEach(() => setDbForTests(undefined));

describe("editorial metrics (D-157)", () => {
  it("knows every pipeline state, and which X endpoint a request is", () => {
    expect([...metrics.EDITORIAL_STATES]).toEqual([...pipeline.PIPELINE_STATES]);
    expect(["https://api.x.com/2/tweets/counts/recent?q=1", "https://api.x.com/2/tweets/search/recent", "https://api.x.com/2/trends/by/woeid/23424848", "https://api.x.com/2/users/personalized_trends", "https://api.x.com/2/users/me"].map(endpointOf)).toEqual(["counts_recent", "search_recent", "trends_by_woeid", "personalized_trends", "other"]);
  });

  it("renders the counters and the database gauges", async () => {
    const id = (await cal.createItemWithMeta({ title: "A calendar item whose checks failed" }, { source: "manual" }))!;
    await pipeline.moveTo(id, "validation_failed", { actor: "test", note: "No cover." });
    await db.execute(sql`insert into seo_topic_candidates (fingerprint, title, status) values ('a', 'Topic A', 'new'), ('b', 'Topic B', 'rejected'), ('c', 'Topic C', 'new'), ('d', 'Topic D', 'archived'), ('e', 'Topic E', 'trashed')`);
    await db.execute(sql`insert into setting (key, value) values ('editorial_automation', ${JSON.stringify({ policy: "approval", paused: true })}::jsonb), ('x_api_capabilities', ${JSON.stringify({ checkedAt: "2027-01-01T00:00:00Z", endpoints: { search_recent: { state: "available" }, trends_by_woeid: { state: "not_permitted" } } })}::jsonb)`);
    await db.execute(sql`insert into seo_sync_jobs (job_type, trigger, status, correlation_id, api_requests, started_at) values ('x_discovery', 'schedule', 'succeeded', 'run-1', 7, now())`);
    await db.execute(sql`insert into seo_topic_models (version, coefficients, intercept, means, metrics, n_samples, active) values (1, '{"contentGap": 2}', -1, '{}', '{"auc_model": 0.81, "auc_weights": 0.62}', 120, true)`);
    metrics.recordXRequest("search_recent", "ok");
    metrics.recordXRequest("trends_by_woeid", "auth");
    metrics.recordXRequest("anything", "weird");
    metrics.recordEditorialImage("article", "requested", 2);
    metrics.recordEditorialTick("ok", 0.2, { drafted: 1, advanced: 3, scheduled: 0 });
    metrics.recordEditorialPublishHeld();
    metrics.recordEditorialTopicValidation("rejected");

    const text = await metrics.renderMetrics();
    expect(text).toMatch(/moks_editorial_transitions_total\{state="validation_failed"\} \d+/);
    expect(text).toContain('moks_editorial_items{state="validation_failed"} 1');
    expect(text).toContain('moks_editorial_items{state="published"} 0');
    expect(text).toMatch(/moks_editorial_oldest_item_seconds\{state="validation_failed"\} [\d.]+/);
    expect(text).toContain('moks_editorial_topics{status="new"} 2');
    // G-EV-3 (Phase 15): removed topics are counted, and the validation counter is exported.
    expect(text).toContain('moks_editorial_topics{status="archived"} 1');
    expect(text).toContain('moks_editorial_topics{status="trashed"} 1');
    expect(text).toContain('moks_editorial_topics{status="deleted"} 0');
    expect(text).toMatch(/moks_editorial_topic_validation_total\{outcome="rejected"\} \d+/);
    expect(text).toContain('moks_editorial_topics_open{validation_status="new"} 2');
    expect(text).toContain("moks_editorial_automation_paused 1");
    expect(text).toContain('moks_editorial_publishing_policy{policy="approval"} 1');
    expect(text).toContain('moks_editorial_publishing_policy{policy="auto"} 0');
    expect(text).toContain('moks_editorial_x_endpoint_state{endpoint="trends_by_woeid",state="not_permitted"} 1');
    expect(text).toContain('moks_editorial_x_endpoint_state{endpoint="counts_recent",state="available"} 0');
    expect(text).toContain("moks_editorial_x_requests_month 7");
    // KAN-170 (D-398): the read-only inventory counts are exported per category.
    expect(text).toMatch(/moks_editorial_inventory_findings\{category="item_post_deleted",resolution="automatic"\} 0/);
    expect(text).toContain("moks_editorial_inventory_truncated 0");
    expect(text).toMatch(/moks_editorial_inventory_timestamp_seconds \d+/);
    expect(text).toContain("moks_editorial_topic_model_active 1");
    expect(text).toContain('moks_editorial_topic_model_auc{scorer="model"} 0.81');
    expect(text).toContain("moks_editorial_outcome_articles 0");
    expect(text).toMatch(/moks_editorial_x_requests_total\{endpoint="search_recent",outcome="ok"\} \d+/);
    expect(text).toMatch(/moks_editorial_x_requests_total\{endpoint="other",outcome="other"\} \d+/);
    expect(text).toMatch(/moks_editorial_pipeline_images_total\{kind="article",status="requested"\} \d+/);
    expect(text).toMatch(/moks_editorial_tick_items_total\{action="advanced"\} \d+/);
    expect(text).toMatch(/moks_editorial_tick_duration_seconds_count\{outcome="ok"\} \d+/);
    expect(text).toMatch(/moks_editorial_publish_held_total \d+/);
  });
});
