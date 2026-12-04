// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { planImages, type PlanSlot } from "@/lib/media-gen/plan";

/** Plan images (D-143): the list shows each suggestion with its place and reason, starts one on request, and says why
 * the other sections get nothing. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { ImagePlanDialog, placementLabel } = await import("@/components/admin/media-gen/ImagePlanDialog");

const filler = (n: number) => `${Array.from({ length: n }, (_, i) => ["the", "team", "wrote", "about", "calm", "ideas"][i % 6]).join(" ")}.`;
const BODY = [
  `## Architecture\nRequests pass the gateway to the cluster, where each pod calls the database. ${filler(90)}`,
  `## Why it matters\n${filler(620)}`, // ~730 words in all: room for two section visuals
  `## Notes\n${filler(20)}`,
].join("\n\n");
const plan = planImages({ title: "Serving requests on k3s", summary: "How one request is served.", body: BODY, hasCover: false, kind: "article" });

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const render = (props: Partial<Parameters<typeof ImagePlanDialog>[0]> = {}) => {
  const onStart = vi.fn<(s: PlanSlot) => void>();
  act(() =>
    root.render(
      <ImagePlanDialog open onClose={() => {}} plan={plan} done={new Set()} canImage={{ enabled: true }} canDraw={{ enabled: true }} onStart={onStart} {...props} />,
    ),
  );
  return { onStart, items: () => [...document.body.querySelectorAll('[aria-label="Suggested images"] > li')] };
};
const button = (li: Element) => li.querySelector("button")!;

describe("the Plan images dialog", () => {
  it("lists the cover and each section's suggestion with its place and reason", () => {
    expect(plan.slots.map((s) => s.id)).toEqual(["cover", "s1-architecture", "s2-illustration"]);
    const { items } = render();
    const rows = items();
    expect(rows.map((li) => li.querySelector("p")!.textContent)).toEqual(["Cover", "End of “Architecture”", "End of “Why it matters”"]);
    expect(rows[1]!.textContent).toContain("Architecture diagram (drawn, exact labels)");
    expect(rows[1]!.textContent).toContain("gateway, cluster, pod, database");
    expect(rows.map((li) => button(li).textContent)).toEqual(["✨ Generate", "📊 Draw it", "✨ Generate"]);
    expect(document.body.textContent).toContain("Not suggested (1)");
    expect(document.body.textContent).toContain("Notes: Short (20 words)");
    expect(placementLabel(plan.slots[0]!)).toBe("Cover");
  });

  it("starts the suggestion the author picks", () => {
    const { onStart, items } = render();
    act(() => button(items()[1]!).click());
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ id: "s1-architecture", type: "drawn", layout: "architecture" }));
  });

  it("marks what was added and says why an option is off", () => {
    const { items } = render({ done: new Set(["cover"]), canDraw: { enabled: false, reason: "Configure media storage (R2) first." } });
    const rows = items();
    expect(rows[0]!.textContent).toContain("✓ Added");
    expect(rows[0]!.querySelector("button")).toBeNull();
    expect(button(rows[1]!).disabled).toBe(true);
    expect(rows[1]!.textContent).toContain("Configure media storage (R2) first.");
    expect(button(rows[2]!).disabled).toBe(false);
  });

  it("says so when the text needs nothing", () => {
    render({ plan: planImages({ title: "x", body: filler(50), hasCover: true, kind: "page" }) });
    expect(document.body.textContent).toContain("Nothing to add");
  });
});
