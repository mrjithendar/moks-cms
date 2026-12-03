// @vitest-environment happy-dom
import { act, type ChangeEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rowToForm } from "@/lib/post-form";

/**
 * D-134 in the post editor: the "SEO & readability" panel (focus keyphrase + live checklist, debounced) and the
 * pre-publish checklist. Problems warn, they never block: Publish anyway publishes.
 */

const actions = vi.hoisted(() => ({
  savePostAction: vi.fn(),
  autosavePostAction: vi.fn(),
  checkSlugAction: vi.fn(),
  discardAutosaveAction: vi.fn(),
  listPostRevisionsAction: vi.fn(),
  loadLatestPostAction: vi.fn(),
  loadPostRevisionAction: vi.fn(),
  trashPostAction: vi.fn(),
}));
vi.mock("@/app/admin/posts/actions", () => actions);
vi.mock("@/app/admin/_actions/shared", () => ({ createPreviewAction: vi.fn(), saveGeneratedAlt: vi.fn() }));
// The SEO title / meta description Suggest buttons (D-131) call server actions; they play no part here, so they never answer.
vi.mock("@/app/admin/_actions/seo-suggest", () => ({ seoSuggestStatusAction: vi.fn(() => new Promise(() => {})), suggestSeoMetaAction: vi.fn() }));
vi.mock("@/components/admin/CoverImagePicker", () => ({ CoverImagePicker: () => null }));
vi.mock("@/components/seo/LinkSuggestions", () => ({ LinkSuggestions: () => null }));
// The Tiptap editor needs a real browser: a textarea stands in for it (same value/onChange contract).
vi.mock("next/dynamic", () => ({
  default: () =>
    function BodyStandIn({ value, onChange }: { value: string; onChange: (md: string) => void }) {
      return <textarea aria-label="Body" value={value} onChange={(e: ChangeEvent<HTMLTextAreaElement>) => onChange(e.target.value)} />;
    },
}));
const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("next/link", () => ({ default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { PostEditor } = await import("@/app/admin/posts/PostEditor");
const { ANALYSIS_DEBOUNCE_MS } = await import("@/components/admin/editor/useLiveAnalysis");
const { PublishChecklistDialog, SeoAnalysisPanel } = await import("@/components/admin/editor/SeoAnalysis");
const { analyseArticle, editorArticleInput } = await import("@/lib/seo-intel/live-analysis");

const initial = {
  ...rowToForm({ collection: "blog", category: "kubernetes", contentType: "tutorial", status: "draft" }),
  title: "Running a Kubernetes ingress controller",
  slug: "kubernetes-ingress-controller",
  description: "How to pick and run a Kubernetes ingress controller in production without surprises for readers.",
  body: "Ingress decides how traffic reaches pods.\n\n## Choosing a controller\n\nSome text.",
};

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  for (const f of Object.values(actions)) f.mockReset();
  actions.checkSlugAction.mockResolvedValue({ available: true });
  actions.savePostAction.mockResolvedValue({ ok: true, id: "p1", version: 1, status: "published", savedAt: "2026-12-03T10:00:00.000Z", publishedAt: "2026-12-03T10:00:00.000Z", message: "Published." });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 4000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await act(async () => sleep(25));
  }
}
const text = () => document.body.textContent ?? "";
const button = (name: RegExp) => [...document.body.querySelectorAll("button")].find((b) => name.test(b.textContent ?? ""));
async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const editor = () => <PostEditor id={null} initial={initial} userId="u1" authorName="Admin" categories={[{ slug: "kubernetes", label: "Kubernetes" }]} imageGeneration={{ enabled: false }} />;

describe("the SEO & readability panel in the post editor", () => {
  it("shows the live checklist after a pause in typing, and re-checks the focus keyphrase once typing pauses again", async () => {
    expect(ANALYSIS_DEBOUNCE_MS).toBe(500);
    await act(async () => root.render(editor()));
    const panel = () => document.querySelector('[data-testid="seo-analysis"]')!;
    expect(panel().textContent).toContain("Analysing…");
    await until(() => !panel().textContent!.includes("Analysing…"));
    expect(panel().textContent).toContain("Search title length");
    expect(panel().textContent).toContain("Reading ease");
    expect(panel().textContent).toContain("Add a focus keyphrase to check where it appears.");

    await type(document.querySelector<HTMLInputElement>("#focusKeyphrase")!, "Kubernetes ingress");
    // Debounced: nothing re-runs on the keystroke itself.
    expect(panel().textContent).not.toContain("The title contains the focus keyphrase.");
    await until(() => panel().textContent!.includes("The title contains the focus keyphrase."));
    expect(panel().textContent).toContain("The URL slug contains the focus keyphrase.");
    expect(panel().textContent).toContain("No subheading (H2–H6) contains the focus keyphrase.");

    // Typing in the body re-checks it too.
    await type(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Body"]')!, "Kubernetes ingress decides how traffic reaches pods.\n\n## A Kubernetes ingress controller\n\nText.");
    await until(() => panel().textContent!.includes("A subheading contains the focus keyphrase."));
    expect(panel().textContent).toContain("The first paragraph contains the focus keyphrase.");
  });

  it("Publish opens the pre-publish checklist; Publish anyway publishes despite problems (warn-only)", async () => {
    await act(async () => root.render(editor()));
    await act(async () => button(/^Publish$/)!.click());
    await until(() => text().includes("Before you publish") && !text().includes("Checking…"));
    const dialog = document.querySelector('[data-testid="publish-checklist"]')!;
    expect(dialog.textContent).toMatch(/problem/);
    expect(dialog.textContent).toContain("No internal links to other articles.");
    expect(dialog.textContent).toContain("you can publish anyway");
    expect(actions.savePostAction).not.toHaveBeenCalled();

    await act(async () => button(/Keep editing/)!.click());
    expect(text()).not.toContain("Before you publish");
    expect(actions.savePostAction).not.toHaveBeenCalled();

    await act(async () => button(/^Publish$/)!.click());
    await until(() => Boolean(button(/Publish anyway/)));
    await act(async () => button(/Publish anyway/)!.click());
    await until(() => actions.savePostAction.mock.calls.length > 0);
    expect(actions.savePostAction).toHaveBeenCalledTimes(1);
    const [id, payload, intent] = actions.savePostAction.mock.calls[0]!;
    expect([id, intent]).toEqual([null, "publish"]);
    expect(payload).toMatchObject({ title: initial.title, focusKeyphrase: null });
  });

  it("the focus keyphrase is part of what Save sends", async () => {
    await act(async () => root.render(editor()));
    await type(document.querySelector<HTMLInputElement>("#focusKeyphrase")!, "ingress controller");
    actions.savePostAction.mockResolvedValue({ ok: true, id: "p1", version: 1, status: "draft", savedAt: "2026-12-03T10:00:00.000Z", publishedAt: null, message: "Draft saved." });
    await act(async () => button(/Save draft/)!.click());
    await until(() => actions.savePostAction.mock.calls.length > 0);
    expect(actions.savePostAction.mock.calls[0]![1]).toMatchObject({ focusKeyphrase: "ingress controller" });
    expect(actions.savePostAction.mock.calls[0]![2]).toBe("save");
  });
});

describe("the checklist components", () => {
  const analysis = analyseArticle(editorArticleInput({ ...initial, focusKeyphrase: "service mesh" }));

  it("the panel lists good checks, problems and suggestions by group", async () => {
    const onChange = vi.fn();
    await act(async () => root.render(<SeoAnalysisPanel analysis={analysis} keyphrase="service mesh" onKeyphraseChange={onChange} />));
    const items = [...host.querySelectorAll("li")];
    expect(items.some((li) => li.dataset.status === "good")).toBe(true);
    expect(items.some((li) => li.dataset.status === "problem")).toBe(true);
    expect([...host.querySelectorAll("section")].map((s) => s.getAttribute("aria-label"))).toEqual(expect.arrayContaining(["Focus keyphrase", "SEO", "Readability"]));
    expect(host.textContent).toContain("The title does not contain the focus keyphrase.");
    expect(host.textContent).toContain("Advice only: nothing here blocks publishing.");
    await type(host.querySelector<HTMLInputElement>("#focusKeyphrase")!, "");
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("says so when the analysis could not run, and the editor carries on", async () => {
    await act(async () => root.render(<SeoAnalysisPanel analysis="failed" keyphrase={null} onKeyphraseChange={() => {}} />));
    expect(host.textContent).toContain("The checks could not run in this browser.");
    expect(host.querySelector("#focusKeyphrase")).not.toBeNull();
  });

  it("the dialog schedules when the date is in the future, lists only what needs attention, and confirms on click", async () => {
    const confirm = vi.fn();
    await act(async () => root.render(<PublishChecklistDialog open onClose={() => {}} onConfirm={confirm} source={{ ...initial, focusKeyphrase: "service mesh" }} scheduleAt="2027-01-05T09:00:00+05:30" />));
    await until(() => !text().includes("Checking…"));
    expect(text()).toContain("Before you schedule");
    expect(text()).toContain("The post will be published on");
    const statuses = [...document.querySelectorAll('[data-testid="publish-checklist"] li')].map((li) => (li as HTMLElement).dataset.status);
    expect(statuses.length).toBeGreaterThan(0);
    expect(statuses.every((s) => s === "problem" || s === "suggestion")).toBe(true);
    await act(async () => button(/Schedule anyway/)!.click());
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});
