/**
 * D-215 (KAN-48): the AI draft notes split into what needs a person and the writer's notes for the editor. The kind is
 * read from the fixed reason text the agent writes after each claim, so the texts must stay equal to the agent's
 * FACT_CHECK_REASONS. The notes below are from the Terraform draft (81277a3c) that came back with 11 notes, 6 of them
 * the writer's own.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { FACT_CHECK_REASONS, isWriterNote, noteKind, noteText, splitNotes } from "@/lib/seo-intel/note-kind";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));

const R = FACT_CHECK_REASONS;
const note = (claim: string, reason: string, severity = "warning") => ({ code: "needs_fact_check", severity, message: `${claim}: ${reason}` });
const TERRAFORM = [
  note("The tutorial's lock file records AWS provider 6.69.1", R.unsupported),
  note("The article no longer states the Terraform version used in the tutorial's CI (1.16.6)", R.editor_note),
  note("The two pitfalls on credentials and the CI split rest only on the site's tutorial", R.unsupported),
  note("I use `init -backend=false` in the check job only because I never plan or apply there", R.author_confirm),
  note("The author's pitfall that a matching resource block does not adopt a hand-made object", R.unsupported),
  note("The precondition on aws_vpc", R.not_run),
  note("The claim that `~> 6.0` allows 6.x but never 7.0 follows from the documented rule", R.editor_note),
  note("Removed from the earlier draft because the facts do not support them", R.editor_note),
  note("The two images and their media paths were kept from the earlier draft", R.editor_note),
  note("No search data was given, so the focus keyword is editorial judgement", R.editor_note),
  note("The two worked examples were re-run in the lab", R.editor_note),
];

describe("note kinds", () => {
  it("are the reason texts the agent writes (seo-agent/app/flows/draft_topic.py FACT_CHECK_REASONS)", () => {
    const py = readFileSync(join(__dirname, "..", "seo-agent", "app", "flows", "draft_topic.py"), "utf8");
    const block = /FACT_CHECK_REASONS = \{([\s\S]*?)\n\}/.exec(py)?.[1] ?? "";
    const agent = Object.fromEntries([...block.matchAll(/"(\w+)": "([^"]+)"/g)].map((m) => [m[1], m[2]]));
    expect(agent).toEqual(R);
  });

  it("reads each note's kind from its reason; other flags have none", () => {
    expect(TERRAFORM.map((n) => noteKind(n.message))).toEqual(["unsupported", "editor_note", "unsupported", "author_confirm", "unsupported", "not_run", "editor_note", "editor_note", "editor_note", "editor_note", "editor_note"]);
    expect(noteKind("External link https://x.example/ is not among the cited sources.")).toBeNull();
    expect(noteKind(`Ends with the words but no colon ${R.editor_note}`)).toBeNull();
  });

  it("splits the Terraform draft's 11 notes into 5 to check and 6 writer's notes, in order", () => {
    const { check, writer } = splitNotes(TERRAFORM);
    expect(check).toHaveLength(5);
    expect(writer).toHaveLength(6);
    expect(check[0]!.message).toContain("6.69.1");
    expect(writer.map((n) => noteText(n.message))[0]).toBe("The article no longer states the Terraform version used in the tutorial's CI (1.16.6)");
  });

  it("keeps an error in the list to check, whatever its kind", () => {
    expect(isWriterNote(note("x", R.editor_note, "error"))).toBe(false);
  });

  it("leaves the text of every other note as it is", () => {
    expect(noteText(TERRAFORM[0]!.message)).toBe(TERRAFORM[0]!.message);
  });
});

describe("CrewNotes", () => {
  it("counts only what needs checking and lists the writer's notes apart, closed", async () => {
    const { CrewNotes } = await import("@/app/admin/posts/[id]/CrewNotes");
    const html = renderToStaticMarkup(<CrewNotes postId="p" notes={{ flags: TERRAFORM, incomplete: null, incompleteBlocks: false, incompleteFixedBy: null }} canResolve />);
    expect(html).toContain("AI draft notes: check these before publishing (5)");
    expect(html).toContain("6 writer&#x27;s notes");
    expect(html).toMatch(/<details class="mt-3[^"]*"><summary[^>]*>Writer&#x27;s notes for the editor \(6\)/); // closed
    expect(html).not.toContain(R.editor_note);
    expect(html).toContain("Not among the research brief&#x27;s verified facts");
  });

  it("with writer's notes only, says there is nothing to check and stays closed", async () => {
    const { CrewNotes } = await import("@/app/admin/posts/[id]/CrewNotes");
    const html = renderToStaticMarkup(<CrewNotes postId="p" notes={{ flags: TERRAFORM.slice(6), incomplete: null, incompleteBlocks: false, incompleteFixedBy: null }} canResolve />);
    expect(html).toMatch(/^<details class="mb-4/); // no "open"
    expect(html).toContain("AI draft notes: nothing to check");
    expect(html).not.toContain("<ul class=\"mt-2 list-disc space-y-1 pl-5\">");
  });
});
