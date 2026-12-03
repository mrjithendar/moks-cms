// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AltRun, AltSuggestion } from "@/lib/media-gen/alt-text";

/** The media library's AI alt text controls (D-132): a suggestion is shown for review and saved only with Accept. */

const actions = vi.hoisted(() => ({
  suggestAltTextAction: vi.fn(),
  pendingAltSuggestionAction: vi.fn(),
  acceptAltSuggestionAction: vi.fn(),
  rejectAltSuggestionAction: vi.fn(),
  startAltRunAction: vi.fn(),
  cancelAltRunAction: vi.fn(),
  altRunStatusAction: vi.fn(),
}));
vi.mock("@/app/admin/media/alt-text-actions", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { AltTextSuggest } = await import("@/app/admin/media/AltTextSuggest");
const { AltTextBulk } = await import("@/app/admin/media/AltTextBulk");

const MEDIA = "0b9f3c1e-2a4d-4c6b-8e0f-1a2b3c4d5e6f";
const suggestion: AltSuggestion = { id: "5c0e7b8a-1d2e-4f3a-9b8c-7d6e5f4a3b2c", mediaId: MEDIA, suggestion: "A person typing at a desk", flags: ["people_visible"], status: "pending", source: "single", model: "claude-sonnet-5-5", costUsd: 0.002, finalAlt: null, createdAt: "2026-12-03T00:00:00.000Z", decidedAt: null };
const run = (over: Partial<AltRun> = {}): AltRun => ({ id: "r1", status: "running", total: 40, processed: 12, suggested: 11, failed: 1, costUsd: 0.02, model: "claude-sonnet-5-5", error: null, createdAt: "2026-12-03T00:00:00.000Z", finishedAt: null, ...over });

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  for (const f of Object.values(actions)) f.mockReset();
  actions.pendingAltSuggestionAction.mockResolvedValue(null);
  actions.altRunStatusAction.mockResolvedValue({ run: null, pending: 0, missing: 0 });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const button = (name: RegExp) => [...host.querySelectorAll("button")].find((b) => name.test(b.textContent ?? ""));
const click = async (name: RegExp) => {
  const b = button(name);
  if (!b) throw new Error(`no button ${name}`);
  await act(async () => b.click());
};

describe("Suggest alt text in the image details", () => {
  it("shows the suggestion for review and saves only with Accept, as edited", async () => {
    actions.suggestAltTextAction.mockResolvedValue({ ok: true, value: suggestion });
    actions.acceptAltSuggestionAction.mockResolvedValue({ ok: true, value: { mediaId: MEDIA, alt: "A person typing at a laptop" } });
    const accepted = vi.fn();
    await act(async () => root.render(<AltTextSuggest mediaId={MEDIA} onAccepted={accepted} />));
    await click(/Suggest alt text/);
    expect(actions.suggestAltTextAction).toHaveBeenCalledWith(MEDIA);
    const box = host.querySelector("textarea")!;
    expect(box.value).toBe("A person typing at a desk");
    expect(host.textContent).toMatch(/People are visible/);
    // Shown, not saved.
    expect(actions.acceptAltSuggestionAction).not.toHaveBeenCalled();
    expect(accepted).not.toHaveBeenCalled();

    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      set.call(box, "A person typing at a laptop");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(/Accept and save/);
    expect(actions.acceptAltSuggestionAction).toHaveBeenCalledWith(suggestion.id, "A person typing at a laptop");
    expect(accepted).toHaveBeenCalledWith("A person typing at a laptop");
    expect(host.querySelector("textarea")).toBeNull();
  });

  it("says why when the model cannot read images", async () => {
    actions.suggestAltTextAction.mockResolvedValue({ ok: false, error: "The model behind “x” cannot read images: its model info in LiteLLM does not say supports_vision." });
    await act(async () => root.render(<AltTextSuggest mediaId={MEDIA} onAccepted={() => {}} />));
    await click(/Suggest alt text/);
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/cannot read images/);
    expect(host.querySelector("textarea")).toBeNull();
  });

  it("shows a suggestion already waiting, and Reject changes nothing on the image", async () => {
    actions.pendingAltSuggestionAction.mockResolvedValue({ ...suggestion, source: "bulk" });
    actions.rejectAltSuggestionAction.mockResolvedValue({ ok: true, value: null });
    const accepted = vi.fn();
    await act(async () => root.render(<AltTextSuggest mediaId={MEDIA} onAccepted={accepted} />));
    expect(host.textContent).toMatch(/from the bulk run/);
    await click(/^Reject$/);
    expect(actions.rejectAltSuggestionAction).toHaveBeenCalledWith(suggestion.id);
    expect(accepted).not.toHaveBeenCalled();
  });
});

describe("the bulk action", () => {
  it("offers admins a run for the images missing alt text, and links to the review queue", async () => {
    await act(async () => root.render(<AltTextBulk initial={{ run: null, pending: 3, missing: 7 }} isAdmin />));
    expect(button(/Suggest alt text for 7 image/)).toBeDefined();
    expect(host.querySelector('a[href="/admin/media/alt-text"]')?.textContent).toMatch(/Review 3 suggestion/);
  });

  it("does not offer authors the run", async () => {
    await act(async () => root.render(<AltTextBulk initial={{ run: null, pending: 0, missing: 7 }} isAdmin={false} />));
    expect(button(/Suggest alt text for/)).toBeUndefined();
    expect(host.textContent).toMatch(/An admin can have a vision model suggest it/);
  });

  it("shows a running run's progress", async () => {
    actions.altRunStatusAction.mockResolvedValue({ run: run(), pending: 11, missing: 28 });
    await act(async () => root.render(<AltTextBulk initial={{ run: run(), pending: 11, missing: 28 }} isAdmin />));
    expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("12");
    expect(host.textContent).toMatch(/12 of 40 image\(s\) looked at, 11 suggestion\(s\) written, 1 failed/);
    expect(button(/^Stop$/)).toBeDefined();
    expect(button(/Suggest alt text for/)).toBeUndefined();
  });

  it("shows nothing when there is nothing to do", async () => {
    await act(async () => root.render(<AltTextBulk initial={{ run: null, pending: 0, missing: 0 }} isAdmin />));
    expect(host.innerHTML).toBe("");
  });
});
