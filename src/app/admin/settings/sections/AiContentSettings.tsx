"use client";

import { startTransition, useActionState, useState, type FormEvent, type ReactNode } from "react";
import { Alert, Button, Field, Input } from "@/components/ui/form";
import { saveAiContentAction, type AiContentFormState } from "./ai-content-actions";

export type AiContentFormInitial = { markdown: boolean; llmsFull: boolean; llmsFullMaxBytes: number | null; contentSignals: boolean };

function Switch({ name, checked, onChange, title, children }: { name: string; checked: boolean; onChange: (v: boolean) => void; title: string; children: ReactNode }) {
  return (
    <label className="flex items-start gap-3">
      <input type="checkbox" name={name} value="true" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-1 h-4 w-4 shrink-0" />
      <span className="min-w-0">
        <span className="block text-sm font-medium text-fg">{title}</span>
        <span className="mt-0.5 block text-sm text-fg-subtle">{children}</span>
      </span>
    </label>
  );
}

/**
 * Settings → Search & SEO → Content for AI agents (D-125): one switch per feature, all off by default, and the size of
 * an llms-full.txt page (empty = no cap). `signal` is the Content-Signal line robots.txt's `*` group gets from the AI
 * crawler policy now (lib/seo/content-signals.ts), shown while the switch is on.
 */
export function AiContentSettings({ initial, origin, signal, example, minBytes }: { initial: AiContentFormInitial; origin: string; signal: string; example: string | null; minBytes: number }) {
  const [state, save, saving] = useActionState<AiContentFormState, FormData>(saveAiContentAction, {});
  const [markdown, setMarkdown] = useState(initial.markdown);
  const [llmsFull, setLlmsFull] = useState(initial.llmsFull);
  const [contentSignals, setContentSignals] = useState(initial.contentSignals);
  const [maxBytes, setMaxBytes] = useState(initial.llmsFullMaxBytes === null ? "" : String(initial.llmsFullMaxBytes));

  // Submit without React's automatic form reset, so a refused save keeps what was typed.
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    startTransition(() => save(data));
  };

  return (
    <form onSubmit={onSubmit} className="space-y-6" noValidate>
      <Switch name="markdown" checked={markdown} onChange={setMarkdown} title="Markdown versions of articles">
        Each article an AI agent may read is also served as Markdown at its address plus <code>.md</code>
        {example ? (
          <>
            {" "}(for example <a href={example} className="link" target="_blank" rel="noopener">{example.replace(origin, "")}</a>)
          </>
        ) : null}
        , and at its own address to requests that ask for <code>text/markdown</code> (Accept header). llms.txt and each article&apos;s head
        (rel=&quot;alternate&quot;) link it. Members-only articles give their free preview only; noindex articles, drafts and trashed posts have none.
      </Switch>

      <div className="space-y-3">
        <Switch name="llmsFull" checked={llmsFull} onChange={setLlmsFull} title="llms-full.txt">
          {origin}/llms-full.txt: the full text of those articles in one Markdown file, newest first, linked from llms.txt.
        </Switch>
        <div className="pl-7">
          <Field
            label="llms-full.txt page size (bytes)"
            htmlFor="ai-content-max-bytes"
            optional
            hint={`Empty = no cap: the whole text in one file. With a number, the file is split into pages of at most that many bytes (UTF-8): /llms-full.txt is page 1, /llms-full.txt?page=2 the next, and each page names the next one. At least ${minBytes}.`}
          >
            <Input id="ai-content-max-bytes" name="llmsFullMaxBytes" inputMode="numeric" autoComplete="off" value={maxBytes} onChange={(e) => setMaxBytes(e.target.value)} className="max-w-60" aria-describedby="ai-content-max-bytes-hint" />
          </Field>
        </div>
      </div>

      <div className="space-y-2">
        <Switch name="contentSignals" checked={contentSignals} onChange={setContentSignals} title="Content-Signal lines in robots.txt">
          Adds the Content Signals Policy (contentsignals.org) at the top of robots.txt and a Content-Signal line to every group that may crawl, from the AI
          crawler policy above: ai-input follows Answer engines, ai-train follows Model training, and search is yes wherever robots.txt lets a crawler in.
          Markdown versions and llms-full.txt send the same signal as a header.
        </Switch>
        {contentSignals && (
          <pre data-testid="content-signal-preview" className="ml-7 overflow-x-auto rounded-lg border border-line bg-surface-muted p-3 font-mono text-xs text-fg">{`User-agent: *\n${signal}`}</pre>
        )}
      </div>

      {state.ok && <Alert tone="success">{state.ok}</Alert>}
      {state.error && (
        <Alert tone="error">
          <p>{state.error}</p>
          {state.issues?.length ? <ul className="mt-1 list-disc space-y-0.5 pl-4">{state.issues.map((m, i) => <li key={i}>{m}</li>)}</ul> : null}
        </Alert>
      )}
      <Button type="submit" loading={saving}>Save</Button>
    </form>
  );
}
