import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GovernanceStatusLine, PublishingRecord } from "@/components/editorial/GovernanceSummary";

/**
 * Phase 12 (D-354): the Publication panel shows the publishing status in the governance policy's words and the
 * immutable publishing record. The status and the words come from the server (publicationView); these components only
 * draw them.
 */
const labels = { approved: "Approved", approval_cleared: "Approval cleared", published: "Published", rolled_back: "Rolled back" };
const fmt = (iso: string) => iso.slice(0, 16).replace("T", " ");

describe("Publication panel: governance status and publishing record (D-354)", () => {
  it("shows the status label the server sent", () => {
    const html = renderToStaticMarkup(<GovernanceStatusLine governance={{ status: "changes_requested", label: "Changes requested" }} />);
    expect(html).toContain("Publishing status: ");
    expect(html).toContain("Changes requested");
    expect(html).toContain('data-status="changes_requested"');
  });

  it("lists the records newest first in words, with the version and a reason when there is one", () => {
    const audit = [
      { id: "3", event: "rolled_back", actor: "admin@example.com", postVersion: 7, detail: { reason: "Bad edit" }, at: "2026-12-16T05:10:00.000Z" },
      { id: "2", event: "published", actor: "publish_flow", postVersion: 6, detail: {}, at: "2026-12-16T05:00:00.000Z" },
      { id: "1", event: "approved", actor: "admin@example.com", postVersion: null, detail: {}, at: "2026-12-16T04:59:00.000Z" },
    ];
    const html = renderToStaticMarkup(<PublishingRecord audit={audit} eventLabels={labels} formatAt={fmt} />);
    expect(html).toContain("Publishing record");
    const items = html.match(/<li>(.*?)<\/li>/g)!.map((li) => li.replace(/<[^>]+>/g, ""));
    expect(items).toEqual([
      "2026-12-16 05:10 · Rolled back · admin@example.com · version 7 · Bad edit",
      "2026-12-16 05:00 · Published · publish_flow · version 6",
      "2026-12-16 04:59 · Approved · admin@example.com",
    ]);
  });

  it("falls back to the stored event name for an event it has no words for, and draws nothing with no records", () => {
    const html = renderToStaticMarkup(<PublishingRecord audit={[{ id: "1", event: "something_new", actor: "x", postVersion: null, detail: {}, at: "2026-12-16T00:00:00.000Z" }]} eventLabels={labels} formatAt={fmt} />);
    expect(html).toContain("something_new");
    expect(renderToStaticMarkup(<PublishingRecord audit={[]} eventLabels={labels} formatAt={fmt} />)).toBe("");
  });
});
