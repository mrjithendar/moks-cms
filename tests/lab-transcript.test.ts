/** KAN-127: the lab's per-block transcript on a draft, its flag links and its rendering as text only. */
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { LabTranscript } from "@/components/seo/LabTranscript";
import { LAB_STDERR_MAX, labBlockForFlag, labTranscriptOf } from "@/lib/editorial/lab-transcript";
import { clipAtWord, FACT_CHECK_CLAIM_MAX } from "@/lib/seo-agent/callbacks";

vi.mock("server-only", () => ({}));

const entry = (over: Record<string, unknown> = {}) => ({ block: 2, mode: "sandbox", command: "ssh-keygen -l -f key.pub", outcome: "failed", exit_code: 2, stdout: "", stderr: "key.pub: No such file", seconds: 0.31, notes: ["Ephemeral lab (sandbox) failed with exit 2: key.pub: No such file"], ...over });

describe("a draft's lab transcript", () => {
  it("reads a crew draft's and a Git article's, in block order, skipping what is not an entry", () => {
    const doc = { lab_transcript: [entry(), entry({ block: 1, outcome: "passed", exit_code: 0 }), "junk", { block: 3 }] };
    expect(labTranscriptOf(doc).map((b) => [b.block, b.outcome, b.exitCode])).toEqual([[1, "passed", 0], [2, "failed", 2]]);
    expect(labTranscriptOf(JSON.stringify({ lab: { status: "done", transcript: [entry()] } }))).toHaveLength(1);
    expect(labTranscriptOf(null)).toEqual([]);
    expect(labTranscriptOf({ lab_transcript: [entry({ stderr: "e".repeat(LAB_STDERR_MAX + 9), outcome: "weird" })] })[0]).toMatchObject({ outcome: "not_verified", stderr: "e".repeat(LAB_STDERR_MAX) });
  });

  it("links a lab flag, as the review shows it, to its block; other flags to none", () => {
    const t = labTranscriptOf({ lab_transcript: [entry({ command: "ssh-keygen  -l\n -f key.pub" })] });
    const reason = entry().notes[0]!;
    const message = `${clipAtWord("ssh-keygen  -l\n -f key.pub", FACT_CHECK_CLAIM_MAX)}: ${reason}`;
    expect(labBlockForFlag(message, t)).toBe(2);
    expect(labBlockForFlag(`ssh-keygen -l -f key.pub: some other reason`, t)).toBeNull();
    expect(labBlockForFlag(`Meta description is 90 characters (aim for 120–155).`, t)).toBeNull();
  });

  it("renders command output as text, never as HTML", () => {
    const t = labTranscriptOf({ lab_transcript: [entry({ stdout: '<img src=x onerror="alert(1)">', stderr: "<script>alert(2)</script>" })] });
    const html = renderToStaticMarkup(createElement(LabTranscript, { transcript: t }));
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(2)&lt;/script&gt;");
    expect(html).toContain('id="lab-block-2"');
    expect(html).toMatch(/exit 2/);
  });
});
