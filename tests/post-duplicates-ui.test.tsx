// @vitest-environment happy-dom
import { act, type ChangeEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rowToForm } from "@/lib/post-form";

/**
 * Duplicate posts in the post editor: when the server refuses a save because a live post has the same title or meta
 * description, an admin gets "… this copy anyway" (sent as allowDuplicate); anyone else only sees the reasons.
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
vi.mock("@/app/admin/_actions/seo-suggest", () => ({ seoSuggestStatusAction: vi.fn(() => new Promise(() => {})), suggestSeoMetaAction: vi.fn() }));
vi.mock("@/components/admin/CoverImagePicker", () => ({ CoverImagePicker: () => null }));
vi.mock("@/components/seo/LinkSuggestions", () => ({ LinkSuggestions: () => null }));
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

const initial = {
  ...rowToForm({ collection: "blog", category: "ai-engineering", contentType: "tutorial", status: "published", publishedAt: new Date("2026-11-16T10:00:00Z") }),
  title: "CrewAI as the Only Job Engine: Flows and Crews Behind jithendar.com",
  slug: "crewai-flows-crews-jithendar-com",
  description: "How jithendar.com runs every AI workflow and scheduled SEO job as a CrewAI Flow: Postgres state and one kickoff path.",
  body: "## Flows\n\nEvery job is a flow.",
};
const issue = "title: /blog/crewai-flows-crews-jithendar-com-seo-agent (published) already has this title. Update that post instead of adding a second copy, or give this post a title of its own.";
const refused = (canOverride: boolean) => ({ ok: false, error: "Another post already has this title or meta description.", issues: [issue], duplicate: { canOverride } });
const saved = { ok: true, id: "p1", version: 3, status: "published", savedAt: "2026-12-05T10:00:00.000Z", publishedAt: "2026-11-16T10:00:00.000Z", message: "Updated." };

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  for (const f of Object.values(actions)) f.mockReset();
  actions.checkSlugAction.mockResolvedValue({ available: true });
  actions.listPostRevisionsAction.mockResolvedValue([]);
  actions.autosavePostAction.mockResolvedValue({ ok: true, savedAt: "2026-12-05T10:00:00.000Z" });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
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
const editor = () => <PostEditor id="p1" version={2} initial={initial} userId="u1" authorName="Admin" categories={[{ slug: "ai-engineering", label: "AI engineering" }]} imageGeneration={{ enabled: false }} canPin />;

describe("a save the duplicate check refused", () => {
  it("shows the reasons and lets an admin save this copy anyway, which sends allowDuplicate", async () => {
    actions.savePostAction.mockResolvedValueOnce(refused(true)).mockResolvedValueOnce(saved);
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    await act(async () => root.render(editor()));
    await act(async () => button(/^Update$/)!.click());
    await until(() => text().includes("already has this title"));
    expect(text()).toContain("Another post already has this title or meta description.");
    expect(actions.savePostAction.mock.calls[0]![4]).toBeUndefined();

    await act(async () => button(/Update this copy anyway/)!.click());
    await until(() => actions.savePostAction.mock.calls.length === 2);
    expect(confirm).toHaveBeenCalledTimes(1);
    const [id, , intent, baseVersion, opts] = actions.savePostAction.mock.calls[1]!;
    expect([id, intent, baseVersion, opts]).toEqual(["p1", "save", 2, { allowDuplicate: true }]);
    await until(() => !text().includes("already has this title"));
    expect(button(/this copy anyway/)).toBeUndefined();
  });

  it("offers nothing to an author: the reasons only", async () => {
    actions.savePostAction.mockResolvedValue(refused(false));
    await act(async () => root.render(editor()));
    await act(async () => button(/^Update$/)!.click());
    await until(() => text().includes("already has this title"));
    expect(button(/this copy anyway/)).toBeUndefined();
  });
});
