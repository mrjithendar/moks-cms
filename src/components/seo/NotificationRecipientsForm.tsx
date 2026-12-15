"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useUnsavedChanges } from "@/components/admin/SettingsSections";
import { Alert, Button, Field, Textarea } from "@/components/ui/form";
import { issuesByPath } from "@/lib/seo-intel/settings-meta";

export const RECIPIENT_FIELDS = [
  { path: "reports.recipients", label: "Report recipients", hint: "The SEO-AI reports: the weekly and monthly briefings go to them, and they are offered when a report is emailed." },
  { path: "drafts.digest.recipients", label: "Draft digest recipients", hint: "The weekly digest of drafts waiting for review." },
] as const;

type Path = (typeof RECIPIENT_FIELDS)[number]["path"];
const parse = (text: string) => text.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);

/**
 * Who receives the editorial emails: the one place these lists are changed (MOVED_FIELDS in settings-meta.ts). The
 * stuck-item and post-publish alerts go to both lists. It saves only these two fields, by their dotted paths, so the
 * Reports and AI & drafts areas (which turn the emails on or off) are never overwritten. Up to 10 addresses each.
 */
export function NotificationRecipientsForm({ initial }: { initial: Record<Path, string[]> }) {
  const router = useRouter();
  const [text, setText] = useState<Record<Path, string>>(() => ({ "reports.recipients": initial["reports.recipients"].join("\n"), "drafts.digest.recipients": initial["drafts.digest.recipients"].join("\n") }));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; issues?: string[] } | null>(null);
  const dirty = RECIPIENT_FIELDS.some((f) => parse(text[f.path]).join(",") !== initial[f.path].join(","));
  useUnsavedChanges(dirty);
  const issues = issuesByPath(result?.ok === false ? (result.issues ?? []) : []);
  const errorOf = (path: string) => Object.entries(issues).filter(([p]) => p === path || p.startsWith(`${path}.`)).flatMap(([, m]) => m)[0];

  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setResult(null);
        const body: Record<string, unknown> = { only: RECIPIENT_FIELDS.map((f) => f.path) };
        for (const f of RECIPIENT_FIELDS) body[f.path] = parse(text[f.path]);
        const res = await fetch("/api/admin/seo/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
        const data = (await res?.json().catch(() => ({}))) as { error?: string; issues?: string[] } | undefined;
        setBusy(false);
        if (res?.ok) {
          setResult({ ok: true, text: "Saved." });
          router.refresh();
        } else setResult({ ok: false, text: data?.error ?? "Could not save.", issues: data?.issues });
      }}
    >
      {RECIPIENT_FIELDS.map((f) => {
        const id = `recipients-${f.path.replaceAll(".", "-")}`;
        const error = errorOf(f.path);
        return (
          <Field key={f.path} label={f.label} htmlFor={id} hint={`${f.hint} One address per line.`} error={error}>
            <Textarea
              id={id}
              rows={3}
              value={text[f.path]}
              onChange={(e) => setText((cur) => ({ ...cur, [f.path]: e.target.value }))}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : `${id}-hint`}
            />
          </Field>
        );
      })}
      {result && <Alert tone={result.ok ? "success" : "error"}>{result.text}</Alert>}
      <Button type="submit" loading={busy} disabled={!dirty}>
        Save recipients
      </Button>
    </form>
  );
}
