// "Improve my prompt with AI" in the image dialogs (owner request 2026-12-01). Off must mean the image model gets the
// prompt box as written, so for an article the box has to hold the article's words; on again gives the article back.
import { afterEach, describe, expect, it, vi } from "vitest";
import { articleWords, rememberEnhancement, rememberedEnhancement, sectionHeadings, withEnhancement } from "@/components/admin/media-gen/enhancement";
import type { FormValues } from "@/components/admin/media-gen/GenerationForm";

const ARTICLE = { title: "Building a Contabo k3s Cluster", summary: "Terraform, Ansible and one GitHub Actions workflow." };
const WORDS = "An image for the article “Building a Contabo k3s Cluster”. Terraform, Ansible and one GitHub Actions workflow.";
// The dialog's starting values for a cover (GenerationForm's initialValues; the component module itself needs Next.js).
function initialValues(over: Partial<FormValues> = {}): FormValues {
  return { kind: "image", purpose: "featured", preset: "", source: "prompt", prompt: "", size: "", count: 1, quality: "", outputFormat: "", transparent: false, seconds: "", reference: null, mode: "crew", review: true, enhance: true, composition: "", lighting: "", camera: "", setting: "", palette: "", avoid: "", ...over };
}
const cover = () => initialValues({ purpose: "featured", source: "summary", prompt: "", count: 2 });

describe("withEnhancement", () => {
  it("off: the prompt box holds the article's words, and is sent as the whole prompt (through the same flow)", () => {
    const off = withEnhancement(cover(), false, ARTICLE);
    expect(off).toMatchObject({ enhance: false, mode: "crew", source: "prompt", prompt: WORDS }); // still the crew's flow
    expect(articleWords({ title: "  ", summary: null })).toBe("An image for the article “Untitled”.");
  });

  it("off keeps what the person had added, after the article's words", () => {
    expect(withEnhancement({ ...cover(), prompt: "Dark background." }, false, ARTICLE).prompt).toBe(`${WORDS} Dark background.`);
  });

  it("on again: the article is the starting point again and the addition stays an addition", () => {
    const back = withEnhancement({ ...withEnhancement(cover(), false, ARTICLE), prompt: `${WORDS} Dark background.` }, true, ARTICLE);
    expect(back).toMatchObject({ enhance: true, source: "summary", prompt: "Dark background." });
    // A prompt the person rewrote is theirs: it stays, as their own description.
    const rewritten = withEnhancement({ ...withEnhancement(cover(), false, ARTICLE), prompt: "Four servers in a row." }, true, ARTICLE);
    expect(rewritten).toMatchObject({ enhance: true, source: "prompt", prompt: "Four servers in a row." });
  });

  it("without an article, or with the person's own description, only the switch changes", () => {
    const own = initialValues({ source: "prompt", prompt: "A lighthouse at dusk." });
    expect(withEnhancement(own, false, ARTICLE)).toEqual({ ...own, enhance: false });
    expect(withEnhancement(own, false, null)).toEqual({ ...own, enhance: false });
    expect(withEnhancement({ ...own, enhance: false }, true, null)).toEqual(own);
  });
});

describe("the remembered choice", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is kept in this browser, and is on when nothing (or nothing readable) is stored", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
    expect(rememberedEnhancement()).toBe(true);
    rememberEnhancement(false);
    expect(rememberedEnhancement()).toBe(false);
    rememberEnhancement(true);
    expect(rememberedEnhancement()).toBe(true);
    vi.stubGlobal("window", { localStorage: { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } } });
    expect(rememberedEnhancement()).toBe(true);
    expect(() => rememberEnhancement(false)).not.toThrow();
  });
});

// Run #16, the cover the owner liked, named stages the image model guessed (that article had no summary): with the prompt
// used as written, the article's own section headings go into it.
describe("the article's sections", () => {
  it("are its ## headings as plain words, at most 6, without FAQ, Conclusion and the like", () => {
    const md = ["# Title", "Intro.", "## Why **MLOps** matters", "### A detail", "## [Model training](/x) and `evaluation` ##", "## FAQ", "## Deployment", "## deployment", "## Conclusion", "## Monitoring", "## Guardrails", "## Scaling inference", "## Cost"].join("\n");
    expect(sectionHeadings(md)).toEqual(["Why MLOps matters", "Model training and evaluation", "Deployment", "Monitoring", "Guardrails", "Scaling inference"]);
    expect(sectionHeadings(null)).toEqual([]);
    expect(sectionHeadings(`## ${"x".repeat(80)}`)[0]).toHaveLength(60);
  });

  it("go into the words sent as written", () => {
    expect(articleWords({ title: "LLMOps & MLOps", summary: "", sections: ["Model training", "Deployment"] })).toBe("An image for the article “LLMOps & MLOps”. Its sections: Model training; Deployment.");
    const off = withEnhancement(cover(), false, { ...ARTICLE, sections: ["Terraform", "Ansible"] });
    expect(off.prompt).toBe(`${WORDS} Its sections: Terraform; Ansible.`);
  });
});
