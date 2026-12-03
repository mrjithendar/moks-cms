"use client";

import { useState } from "react";
import { Alert, Button, Field, Input, Textarea } from "@/components/ui/form";
import { buildFaqSource, FAQ_DEFAULT_TITLE, faqDraftProblem, type FaqDraft } from "@/lib/mdx/faq";
import { Dialog } from "../Dialog";

export const EMPTY_FAQ: FaqDraft = { title: FAQ_DEFAULT_TITLE, intro: "", items: [{ question: "", answer: "" }] };

/**
 * The FAQ block's form (D-130): a title, an optional introduction and question/answer pairs. Applying writes the
 * block's Markdown (lib/mdx/faq.ts `buildFaqSource`), which the editor keeps byte for byte like every shortcode.
 */
export function FaqDialog({ initial, onClose, onApply, applyLabel }: { initial: FaqDraft; onClose: () => void; onApply: (source: string) => void; applyLabel: string }) {
  const [d, setD] = useState<FaqDraft>(initial.items.length ? initial : { ...initial, items: EMPTY_FAQ.items });
  const [error, setError] = useState<string | null>(null);
  const item = (i: number, patch: Partial<FaqDraft["items"][number]>) => setD((p) => ({ ...p, items: p.items.map((x, k) => (k === i ? { ...x, ...patch } : x)) }));
  const move = (i: number, dir: -1 | 1) =>
    setD((p) => {
      const items = [...p.items];
      const j = i + dir;
      if (j < 0 || j >= items.length) return p;
      [items[i], items[j]] = [items[j]!, items[i]!];
      return { ...p, items };
    });
  function apply() {
    const problem = faqDraftProblem(d);
    if (problem) return setError(problem);
    onApply(buildFaqSource(d));
  }
  return (
    <Dialog open onClose={onClose} title="FAQ (questions and answers)"
      footer={<div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="button" onClick={apply}>{applyLabel}</Button></div>}>
      <div className="space-y-4">
        <p className="text-sm text-fg-muted">
          Readers see a section with this title and each question as a heading with its answer under it. Search engines get the same questions and answers as FAQPage structured data, built from what the page shows.
        </p>
        {error && <Alert>{error}</Alert>}
        <Field label="Section title" htmlFor="faq-title" hint="The section's heading (H2).">
          <Input id="faq-title" value={d.title} maxLength={120} onChange={(e) => setD({ ...d, title: e.target.value })} data-autofocus />
        </Field>
        <Field label="Introduction" optional htmlFor="faq-intro" hint="Shown under the title; not part of the questions.">
          <Textarea id="faq-intro" rows={2} value={d.intro} onChange={(e) => setD({ ...d, intro: e.target.value })} />
        </Field>
        <ol className="space-y-4">
          {d.items.map((x, i) => (
            <li key={i} className="rounded-xl border border-line p-3">
              <fieldset className="space-y-3">
                <legend className="text-sm font-semibold text-fg">Question {i + 1}</legend>
                <Field label="Question" htmlFor={`faq-q-${i}`}>
                  <Input id={`faq-q-${i}`} value={x.question} maxLength={300} onChange={(e) => item(i, { question: e.target.value })} />
                </Field>
                <Field label="Answer" htmlFor={`faq-a-${i}`} hint="Markdown: bold, links, lists and code work; no headings (a heading starts the next question).">
                  <Textarea id={`faq-a-${i}`} rows={4} value={x.answer} onChange={(e) => item(i, { answer: e.target.value })} />
                </Field>
                <div className="flex flex-wrap gap-1">
                  <Button type="button" variant="ghost" size="sm" disabled={i === 0} onClick={() => move(i, -1)}>Move up</Button>
                  <Button type="button" variant="ghost" size="sm" disabled={i === d.items.length - 1} onClick={() => move(i, 1)}>Move down</Button>
                  <Button type="button" variant="ghost" size="sm" disabled={d.items.length === 1} onClick={() => setD({ ...d, items: d.items.filter((_, k) => k !== i) })}>Remove</Button>
                </div>
              </fieldset>
            </li>
          ))}
        </ol>
        <Button type="button" variant="secondary" size="sm" onClick={() => setD({ ...d, items: [...d.items, { question: "", answer: "" }] })}>Add a question</Button>
      </div>
    </Dialog>
  );
}
