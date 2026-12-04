// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobView } from "@/lib/media-gen/jobs";

/** The status card of a one-click generation (D-147): real stages, then preview, alt text and approval. */

const api = vi.hoisted(() => ({ job: null as unknown, mediaApi: vi.fn(), refresh: vi.fn() }));
vi.mock("@/components/admin/media-gen/client", () => ({
  useJob: () => ({ job: api.job, error: null, refresh: api.refresh }),
  mediaApi: api.mediaApi,
  isActive: (s: string) => ["pending", "queued", "running", "reviewing"].includes(s),
}));
const actions = vi.hoisted(() => ({ saveGeneratedAlt: vi.fn() }));
vi.mock("@/app/admin/_actions/shared", () => actions);
vi.mock("next/link", () => ({ default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { MediaJobCard, elapsed } = await import("@/components/admin/media-gen/MediaJobCard");

const job = (over: Partial<JobView> = {}): JobView =>
  ({
    id: "11111111-1111-4111-8111-111111111111",
    kind: "image",
    jobType: "article_image_generation",
    stage: "generating",
    status: "running",
    step: "generate",
    createdAt: new Date(Date.now() - 12_000).toISOString(),
    completedAt: null,
    runId: "run-1",
    errorMessage: null,
    outputs: [],
    ...over,
  }) as JobView;
const done = () =>
  job({
    stage: "completed",
    status: "completed",
    step: null,
    completedAt: new Date().toISOString(),
    outputs: [{ id: "out-1", kind: "image", status: "accepted", src: "/media/0f8fad5b-d9cb-469f-a165-70867728950e/kong.jpg", mediaId: "0f8fad5b-d9cb-469f-a165-70867728950e", width: 1264, height: 848, metadata: { alt: "Kong routing requests to pods" } }] as unknown as JobView["outputs"],
  });

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  api.mediaApi.mockReset();
  actions.saveGeneratedAlt.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const render = (props: Partial<Parameters<typeof MediaJobCard>[0]> = {}) => {
  const calls = { accept: vi.fn(), dismiss: vi.fn(), replaced: vi.fn() };
  act(() => root.render(<MediaJobCard jobId="11111111-1111-4111-8111-111111111111" acceptLabel="Insert image" target="inline" onAccept={calls.accept} onDismiss={calls.dismiss} onReplaced={calls.replaced} {...props} />));
  return calls;
};
const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);

describe("the job status card", () => {
  it("shows the job type and its real stages while it runs, and can cancel it", async () => {
    api.job = job();
    render();
    expect(host.textContent).toContain("Article image");
    const stages = [...host.querySelectorAll('[aria-label="Stages"] li')].map((li) => li.textContent);
    expect(stages).toEqual(["✓ Queued", "✓ Preparing content", "Generating image", "Validating result", "Saving image", "Completed"]);
    expect(host.querySelector('[aria-current="step"]')?.textContent).toContain("Generating image");
    expect(host.textContent).toMatch(/Started \d{1,2}:\d{2}.* · 1[0-9] s/);
    expect(button("Regenerate")).toBeUndefined();
    api.mediaApi.mockResolvedValue({});
    await act(async () => button("Cancel")!.click());
    expect(api.mediaApi).toHaveBeenCalledWith("/jobs/11111111-1111-4111-8111-111111111111/cancel", "POST", {});
  });

  it("says why it failed and tries again as a new job", async () => {
    api.job = job({ status: "failed", stage: "failed", errorMessage: "LiteLLM refused the request: the budget is used up." });
    const calls = render();
    expect(host.textContent).toContain("the budget is used up");
    api.mediaApi.mockResolvedValue({ job: { id: "22222222-2222-4222-8222-222222222222" } });
    await act(async () => button("Try again")!.click());
    expect(calls.replaced).toHaveBeenCalledWith("22222222-2222-4222-8222-222222222222");
  });

  it("shows the image with its alt text, and inserts it only once approved", async () => {
    api.job = done();
    const calls = render();
    const img = host.querySelector("img")!;
    expect(img.getAttribute("src")).toContain("/media/");
    const alt = host.querySelector("input")!;
    expect(alt.value).toBe("Kong routing requests to pods");
    api.mediaApi.mockResolvedValue({ ok: true });
    await act(async () => button("Insert image")!.click());
    expect(actions.saveGeneratedAlt).not.toHaveBeenCalled(); // unchanged alt text
    expect(api.mediaApi).toHaveBeenCalledWith("/outputs/out-1/used", "POST", { target: "inline" });
    expect(calls.accept).toHaveBeenCalledWith({ src: "/media/0f8fad5b-d9cb-469f-a165-70867728950e/kong.jpg", alt: "Kong routing requests to pods", width: 1264, height: 848 });
    expect(button("Regenerate")).toBeDefined();
    act(() => button("Dismiss")!.click());
    expect(calls.dismiss).toHaveBeenCalled();
  });

  it("says that approving replaces the current cover", () => {
    api.job = done();
    render({ acceptLabel: "Use as cover", target: "featured", replacing: true });
    expect(host.textContent).toContain("“Use as cover” replaces the current image");
    expect(elapsed(65_000)).toBe("1 min 5 s");
  });
});
