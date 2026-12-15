/**
 * D-346: the content formats a calendar article can be written in. The seo-agent's writer reads the same keys
 * (seo-agent/app/flows/writing.py WRITING_FORMATS, held equal by its tests): an item's brief may set one ("format");
 * left empty, the writer infers it from the title and queries. A format guides what the article needs to cover; it is
 * not a fixed template. Client-safe: no server imports.
 */
export const WRITING_FORMATS = [
  { key: "tutorial", label: "Technical tutorial", hint: "Step-by-step: prerequisites, runnable steps, how to check it worked." },
  { key: "architecture", label: "Architecture explanation", hint: "Components, data flow, trade-offs and where it breaks." },
  { key: "troubleshooting", label: "Troubleshooting guide", hint: "Symptom, cause, diagnosis, fix, and how to prevent it." },
  { key: "comparison", label: "Product comparison", hint: "Criteria first, then a fair, sourced comparison and when to pick each." },
  { key: "case_study", label: "Engineering case study", hint: "The problem, what was done, what happened, and what you would change." },
  { key: "news_analysis", label: "News analysis", hint: "What changed, why it matters to engineers, and what to do now." },
  { key: "deep_dive", label: "Technical deep dive", hint: "How it works underneath, with evidence and limits." },
  { key: "benchmark", label: "Benchmark report", hint: "Method, environment and results you measured, nothing invented." },
  { key: "opinion", label: "Opinion article", hint: "A clear position, its reasoning and the strongest counter-argument." },
  { key: "release", label: "Release analysis", hint: "What a release changes, who it affects, and how to upgrade safely." },
] as const;

export type WritingFormat = (typeof WRITING_FORMATS)[number]["key"];

export const WRITING_FORMAT_KEYS = WRITING_FORMATS.map((f) => f.key) as [WritingFormat, ...WritingFormat[]];

export const formatLabel = (key: string | null | undefined) => WRITING_FORMATS.find((f) => f.key === key)?.label ?? null;
