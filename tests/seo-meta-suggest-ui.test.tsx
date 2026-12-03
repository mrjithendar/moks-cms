// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import path from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MetaSuggestions } from "@/lib/seo/meta-suggest";

/** The editors' ✨ Suggest buttons for the SEO title and meta description (D-131): options are shown, only Use fills the field. */

const actions = vi.hoisted(() => ({ seoSuggestStatusAction: vi.fn(), suggestSeoMetaAction: vi.fn() }));
vi.mock("@/app/admin/_actions/seo-suggest", () => actions);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { SeoSuggest, resetSeoSuggestStatus } = await import("@/components/admin/editor/SeoSuggest");

const ROOT = path.resolve(import.meta.dirname, "..");
const POST = "6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f";
const titles: MetaSuggestions = { field: "seoTitle", options: ["GitOps with Argo CD across three clusters", "Argo CD ApplicationSets, step by step", "One repository for every cluster"], dropped: 2, queries: 4, alias: "ops-claude-haiku-latest" };
const props = { field: "seoTitle" as const, kind: "post" as const, id: POST, title: "GitOps with Argo CD", summary: "How I run Argo CD on three clusters, from one repository, with ApplicationSets.", body: "## Why\n\nText.", current: "Saved title" };

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  for (const f of Object.values(actions)) f.mockReset();
  resetSeoSuggestStatus();
  actions.seoSuggestStatusAction.mockResolvedValue({ ok: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const buttons = () => [...host.querySelectorAll("button")];
const button = (name: RegExp) => buttons().find((b) => name.test(b.textContent ?? "") || name.test(b.getAttribute("aria-label") ?? ""));
const click = async (name: RegExp) => {
  const b = button(name);
  if (!b) throw new Error(`no button ${name}`);
  await act(async () => b.click());
};

describe("Suggest in the editors", () => {
  it("shows three options and fills the field only with Use; nothing is saved", async () => {
    actions.suggestSeoMetaAction.mockResolvedValue({ ok: true, value: titles });
    const onPick = vi.fn();
    await act(async () => root.render(<SeoSuggest {...props} onPick={onPick} />));
    await click(/Suggest title/);
    expect(actions.suggestSeoMetaAction).toHaveBeenCalledWith({ kind: "post", id: POST, field: "seoTitle", title: props.title, summary: props.summary, body: props.body, current: "Saved title" });
    const group = host.querySelector('[role="group"]')!;
    expect(group.textContent).toMatch(/Suggested SEO titles/);
    expect(group.querySelectorAll("li")).toHaveLength(3);
    expect(group.textContent).toContain("(41 characters)");
    expect(group.textContent).toMatch(/2 more were left out/);
    expect(group.textContent).toMatch(/nothing is saved until you save the post/);
    expect(onPick).not.toHaveBeenCalled();

    await click(/Use this SEO title: Argo CD ApplicationSets/);
    expect(onPick).toHaveBeenCalledWith("Argo CD ApplicationSets, step by step");
    expect(button(/Use this SEO title: Argo CD ApplicationSets/)!.getAttribute("aria-pressed")).toBe("true");
    // Showing and picking only ever asked for suggestions: no other server action exists here to save anything.
    expect(actions.suggestSeoMetaAction).toHaveBeenCalledTimes(1);

    await click(/^Close$/);
    expect(host.querySelector('[role="group"]')).toBeNull();
  });

  it("is off, with the reason, when no model is configured or the budget is used up", async () => {
    actions.seoSuggestStatusAction.mockResolvedValue({ ok: false, code: "budget", reason: "The LiteLLM budget of this site's key is used up ($10.00 of $10.00), so AI suggestions are off until an admin raises it in LiteLLM or it resets." });
    await act(async () => root.render(<SeoSuggest {...props} onPick={() => {}} />));
    const b = button(/Suggest title/)!;
    expect(b.disabled).toBe(true);
    expect(host.textContent).toMatch(/budget of this site's key is used up \(\$10\.00 of \$10\.00\)/);
    expect(host.querySelector(`#${CSS.escape(b.getAttribute("aria-describedby")!)}`)?.textContent).toMatch(/AI suggestions are off/);
  });

  it("turns off when the call finds the budget used up, and shows other errors", async () => {
    actions.suggestSeoMetaAction.mockResolvedValueOnce({ ok: false, error: "The model did not answer in time or is unavailable. Try again in a minute." });
    actions.suggestSeoMetaAction.mockResolvedValueOnce({ ok: false, error: "LiteLLM refused the call: the budget of this key is used up. No suggestions were made.", off: true });
    await act(async () => root.render(<SeoSuggest {...props} field="seoDescription" current={null} onPick={() => {}} />));
    await click(/Suggest description/);
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/did not answer in time/);
    expect(button(/Suggest description/)!.disabled).toBe(false);
    await click(/Suggest description/);
    expect(button(/Suggest description/)!.disabled).toBe(true);
    expect(host.textContent).toMatch(/No suggestions were made/);
  });

  it("asks for the on/off state once for both buttons", async () => {
    await act(async () =>
      root.render(
        <>
          <SeoSuggest {...props} onPick={() => {}} />
          <SeoSuggest {...props} field="seoDescription" onPick={() => {}} />
        </>,
      ),
    );
    expect(actions.seoSuggestStatusAction).toHaveBeenCalledTimes(1);
    expect(button(/Suggest title/)!.disabled).toBe(false);
    expect(button(/Suggest description/)!.disabled).toBe(false);
  });

  it("sits under both fields of the post and page editors, and a pick only sets the field", () => {
    for (const [file, kind, id] of [["src/app/admin/posts/PostEditor.tsx", "post", "id"], ["src/app/admin/pages/PageEditor.tsx", "page", "originalSlug"]] as const) {
      const src = readFileSync(path.join(ROOT, file), "utf8");
      for (const field of ["seoTitle", "seoDescription"]) {
        const tag = new RegExp(`<SeoSuggest field="${field}" kind="${kind}" id=\\{${id}\\} [^>]*onPick=\\{\\(t\\) => set\\("${field}", t\\)\\} />`);
        expect(src, `${file}: ${field}`).toMatch(tag);
        // Right after its field.
        expect(src.indexOf(`<SeoSuggest field="${field}"`), file).toBeGreaterThan(src.indexOf(`id="${field}"`));
      }
    }
  });
});
