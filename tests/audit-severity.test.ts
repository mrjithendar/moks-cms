import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const { audit, severityOf } = await import("@/lib/audit");

/** G-EV-4: editorial actions that change or stop what readers see carry a severity above info. */
describe("audit severity of editorial actions (G-EV-4)", () => {
  it("marks taking things off the site, refused or failed publications and an emergency pause as warnings", () => {
    for (const a of ["seo.pause", "seo.calendar.unpublished", "seo.calendar.publish_refused", "seo.calendar.publication_verification_failed", "seo.draft.rollback", "seo.mcp.grant_revoked", "post.delete", "news.job.rollback"]) {
      expect(severityOf(a), a).toBe("warning");
    }
  });

  it("marks approvals, requests, settings changes and draft actions as notices", () => {
    for (const a of ["seo.resume", "seo.settings.update", "seo.calendar.publish_held", "seo.calendar.approve", "seo.calendar.quality_approve", "seo.calendar.validation_override", "seo.calendar.publish_requested", "seo.calendar.publish_request_withdrawn", "seo.calendar.publication_cancel", "seo.calendar.publication_retry", "seo.calendar.reject", "seo.draft.approve", "seo.links.auto_publish", "post.publish.scheduled"]) {
      expect(severityOf(a), a).toBe("notice");
    }
  });

  it("leaves routine editorial events and existing mappings as they were", () => {
    expect(severityOf("seo.calendar.publication_verified")).toBe("info");
    expect(severityOf("seo.calendar.created")).toBe("info");
    expect(severityOf("post.publish")).toBe("info");
    expect(severityOf("auth.banned_login")).toBe("critical");
    expect(severityOf("apikey.create")).toBe("warning");
    expect(severityOf("apikey.revoke")).toBe("notice");
  });
});

describe("audit inside the caller's transaction (G-EV-4)", () => {
  let db: Db;
  beforeEach(async () => {
    db = await freshDb();
  });
  afterEach(() => setDbForTests(undefined));

  const actions = async () => rowsOf<{ action: string; severity: string }>(await db.execute(sql`select action, severity from audit_log order by action`));

  it("drops the entry when the change it describes rolls back, and keeps it when it commits", async () => {
    const actor = { id: null, label: "admin@example.com" };
    await expect(
      db.transaction(async (tx) => {
        await audit(actor, "seo.calendar.approve", "rolled-back", {}, { db: tx, request: { ip: null, userAgent: null } });
        throw new Error("the change failed");
      }),
    ).rejects.toThrow("the change failed");
    await db.transaction(async (tx) => {
      await audit(actor, "seo.calendar.unpublished", "kept", {}, { db: tx, request: { ip: null, userAgent: null } });
    });
    expect(await actions()).toEqual([{ action: "seo.calendar.unpublished", severity: "warning" }]);
  });
});
