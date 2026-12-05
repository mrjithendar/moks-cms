"use client";

import { startTransition, useActionState, useMemo, useState, type FormEvent } from "react";
import { Table, td, th } from "@/components/admin/ui";
import { Alert, Button, Field, Select, Textarea } from "@/components/ui/form";
import { AI_CRAWLERS, mergeAiCrawlerPolicy, type AiCrawlerDecision, type AiCrawlerPurpose } from "@/lib/seo/ai-crawlers";
import { blockingKey, blockingMessage, buildRobotsTxt, checkRobotsSettings } from "@/lib/seo/robots";
import { saveRobotsAction, type RobotsFormState } from "./robots-actions";

type Choice = AiCrawlerDecision | "";
export type RobotsFormInitial = { search: Choice; training: Choice; overrides: Partial<Record<string, AiCrawlerDecision>>; extraRules: string; confirmedBlocking: string[] };

const PURPOSE: Record<AiCrawlerPurpose, string> = { search: "Answer engines", training: "Model training" };
const cap = (d: string) => d.charAt(0).toUpperCase() + d.slice(1);
const tokens = (p: AiCrawlerPurpose) => AI_CRAWLERS.filter((c) => c.purpose === p).map((c) => c.token).join(", ");

/**
 * Settings → AI & SEO → Robots.txt & AI crawlers (D-124). The preview is buildRobotsTxt() with the same inputs the
 * route uses (site.json's policy merged with the form's choices, the extra rules, this site's origin), so it is the
 * file production serves after saving; the errors and the blocks that need confirming are checkRobotsSettings(), which
 * the save runs again on the server.
 */
export function RobotsSettings({ initial, defaults, origin, production }: { initial: RobotsFormInitial; defaults: Record<AiCrawlerPurpose, AiCrawlerDecision>; origin: string; production: boolean }) {
  const [state, save, saving] = useActionState<RobotsFormState, FormData>(saveRobotsAction, {});
  const [search, setSearch] = useState<Choice>(initial.search);
  const [training, setTraining] = useState<Choice>(initial.training);
  const [overrides, setOverrides] = useState(initial.overrides);
  const [extraRules, setExtraRules] = useState(initial.extraRules);
  const [confirm, setConfirm] = useState(false);

  const exceptions = Object.values(overrides).filter(Boolean).length;
  const policy = useMemo(() => mergeAiCrawlerPolicy(defaults, { search, training, overrides }), [defaults, search, training, overrides]);
  const check = useMemo(() => checkRobotsSettings({ policy, extraRules }), [policy, extraRules]);
  const preview = useMemo(() => buildRobotsTxt({ indexable: true, origin, policy, extraRules }), [origin, policy, extraRules]);
  const confirmed = state.confirmedBlocking ?? initial.confirmedBlocking;
  const unconfirmed = check.blocking.filter((b) => !confirmed.includes(blockingKey(b)));

  // Submit without React's automatic form reset, so a refused save keeps what was typed.
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    startTransition(() => save(data));
  };
  const setOverride = (token: string, v: Choice) =>
    setOverrides((o) => {
      const next = { ...o };
      if (v) next[token] = v;
      else delete next[token];
      return next;
    });

  return (
    <form onSubmit={onSubmit} className="space-y-8" noValidate>
      <fieldset className="space-y-4">
        <legend className="mb-2 text-base font-semibold text-fg">AI crawlers</legend>
        <p className="text-sm text-fg-muted">
          Each AI crawler gets its own group in robots.txt, so the technical audit can check the policy. Empty choices follow the site&apos;s default (site.json).
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Answer engines (AI search and citations)" htmlFor="robots-search" hint={`${tokens("search")}. Blocking them takes the site out of AI answers.`}>
            <Select id="robots-search" name="search" value={search} onChange={(e) => setSearch(e.target.value as Choice)}>
              <option value="">Site default ({cap(defaults.search)})</option>
              <option value="allow">Allow</option>
              <option value="block">Block</option>
            </Select>
          </Field>
          <Field label="Model training" htmlFor="robots-training" hint={`${tokens("training")}. Blocking them does not affect search or AI answers.`}>
            <Select id="robots-training" name="training" value={training} onChange={(e) => setTraining(e.target.value as Choice)}>
              <option value="">Site default ({cap(defaults.training)})</option>
              <option value="allow">Allow</option>
              <option value="block">Block</option>
            </Select>
          </Field>
        </div>
        {/* Folded while none is set (UI polish phase 5): two group choices cover most sites; the 12-row table is for exceptions. */}
        <details open={exceptions > 0 || undefined} className="space-y-2">
          <summary className="cursor-pointer text-sm font-semibold text-fg">
            Per-crawler exceptions <span className="font-normal text-fg-muted">({exceptions ? `${exceptions} set` : "none set"})</span>
          </summary>
          <p className="mt-2 text-sm text-fg-subtle">A choice here wins over the crawler&apos;s group above.</p>
          <Table head={<tr><th className={th}>Crawler</th><th className={th}>Vendor</th><th className={th}>Group</th><th className={th}>Decision</th></tr>}>
            {AI_CRAWLERS.map((c) => (
              <tr key={c.token}>
                <td className={`${td} font-mono text-xs text-fg`}>{c.token}</td>
                <td className={td}>{c.vendor}</td>
                <td className={td}>{PURPOSE[c.purpose]}</td>
                <td className={`${td} min-w-44`}>
                  <label htmlFor={`robots-override-${c.token}`} className="sr-only">{`Decision for ${c.token}`}</label>
                  <Select id={`robots-override-${c.token}`} name={`override.${c.token}`} value={overrides[c.token] ?? ""} onChange={(e) => setOverride(c.token, e.target.value as Choice)}>
                    <option value="">As its group ({cap(policy[c.purpose])})</option>
                    <option value="allow">Allow</option>
                    <option value="block">Block</option>
                  </Select>
                </td>
              </tr>
            ))}
          </Table>
        </details>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="mb-2 text-base font-semibold text-fg">Extra rules</legend>
        <Field
          label="Extra robots.txt rules"
          htmlFor="robots-extra"
          optional
          hint="Only User-agent, Allow, Disallow and Crawl-delay lines, # comments (not copied to robots.txt) and blank lines; Sitemap lines are added by the site. Rules for User-agent: * apply to every crawler, also to the AI crawlers above and to a crawler named here. Google ignores Crawl-delay."
        >
          <Textarea
            id="robots-extra"
            name="extraRules"
            rows={8}
            value={extraRules}
            onChange={(e) => setExtraRules(e.target.value)}
            className="font-mono text-xs"
            spellCheck={false}
            placeholder={"User-agent: *\nDisallow: /drafts/\n\nUser-agent: AhrefsBot\nCrawl-delay: 10"}
            aria-invalid={check.errors.length > 0 || undefined}
            aria-describedby={check.errors.length ? "robots-extra-errors" : "robots-extra-hint"}
          />
        </Field>
        {check.errors.length > 0 && (
          <div id="robots-extra-errors">
            <Alert tone="error">
              <ul className="list-disc space-y-0.5 pl-4">{check.errors.map((e, i) => <li key={i}>{e.message}</li>)}</ul>
            </Alert>
          </div>
        )}
        {check.blocking.length > 0 && (
          <Alert tone="error">
            <p className="font-semibold">These rules keep search engines away:</p>
            <ul className="list-disc space-y-0.5 pl-4">{check.blocking.map((b) => <li key={blockingKey(b)}>{blockingMessage(b)}</li>)}</ul>
            {unconfirmed.length > 0 ? (
              <label className="mt-2 flex items-start gap-2">
                <input type="checkbox" name="confirmBlocking" value="true" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} className="mt-1" />
                <span>I understand that search engines will stop crawling these addresses. Save these rules anyway.</span>
              </label>
            ) : (
              <p className="mt-2">Confirmed when they were saved.</p>
            )}
          </Alert>
        )}
      </fieldset>

      <details className="space-y-2">
        <summary id="robots-preview-title" className="cursor-pointer text-base font-semibold text-fg">
          Preview robots.txt
        </summary>
        <p className="mt-2 text-sm text-fg-muted">Exactly what {origin}/robots.txt serves in production once saved. It updates as you type.</p>
        {!production && (
          <Alert tone="info">This server is not the production site: its /robots.txt is always “User-agent: * / Allow: /” and every page sends noindex, whatever is set here.</Alert>
        )}
        <pre data-testid="robots-preview" className="max-h-[28rem] overflow-auto rounded-lg border border-line bg-surface-muted p-3 font-mono text-xs leading-5 text-fg">{preview}</pre>
      </details>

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
