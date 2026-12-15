"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { TITLE_MAX, titleTooLong } from "@/lib/editorial/titles";
import { WRITING_FORMATS } from "@/lib/editorial/writing";
import { Button } from "@/components/ui/form";

export type CalendarBrief = {
  /** The search query the article should rank for (Keywords → Plan in calendar, the planning crew, or typed here). */
  primaryKeyword?: string;
  gap?: string;
  audience?: string;
  intent?: string;
  supportingQueries?: string[];
  outline?: string[];
  codeExamples?: string[];
  diagrams?: string[];
  readingTimeMinutes?: number | null;
  notes?: string;
  authorNotes?: string;
  /** D-346: the content format (lib/editorial/writing.ts); empty or missing: the writer infers it. */
  format?: string;
};
type Owner = { id: string; name: string };
type CategoryOption = { slug: string; label: string };

const field = "w-full rounded-md border border-line bg-surface px-2 py-1 text-fg placeholder:text-fg-subtle hover:border-line-strong focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20";

function Line({ name, value, placeholder, onSave, validate, className = "" }: { name: string; value: string; placeholder: string; onSave: (v: string) => void; validate?: (v: string) => string | null; className?: string }) {
  const [prev, setPrev] = useState(value);
  const [v, setV] = useState(value);
  if (prev !== value) {
    setPrev(value);
    setV(value);
  }
  return (
    <input
      aria-label={name}
      value={v}
      placeholder={placeholder}
      className={`${field} ${className}`}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
      onBlur={() => {
        const trimmed = v.trim();
        if (trimmed === value.trim()) return;
        const problem = validate?.(trimmed);
        if (problem) {
          setV(value);
          onSave(`__ERR__:${problem}`);
          return;
        }
        onSave(trimmed);
      }}
    />
  );
}

function Lines({ name, value, placeholder, onSave }: { name: string; value: string[]; placeholder: string; onSave: (v: string[]) => void }) {
  const joined = value.join("\n");
  const [prev, setPrev] = useState(joined);
  const [v, setV] = useState(joined);
  if (prev !== joined) {
    setPrev(joined);
    setV(joined);
  }
  return (
    <textarea
      aria-label={name}
      value={v}
      placeholder={placeholder}
      rows={Math.min(8, Math.max(1, value.length))}
      className={`${field} resize-y`}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== joined && onSave(v.split("\n").map((x) => x.trim()).filter(Boolean))}
    />
  );
}

/**
 * The details of an editorial-calendar item (cluster, category, owner, title, every brief field), editable in place
 * for scheduled and unscheduled items. Each field saves on blur (Enter for one-line fields) through
 * PATCH /api/admin/seo/calendar/{id}; controlled inputs resync on refresh or validation error.
 */
export function CalendarItemFields({
  id,
  title,
  cluster,
  category,
  ownerId,
  owners,
  categories,
  brief,
  published = false,
  compact = false,
}: {
  id: string;
  title: string;
  cluster: string | null;
  category: string | null;
  ownerId: string | null;
  owners: Owner[];
  categories: CategoryOption[];
  brief: CalendarBrief;
  published?: boolean;
  compact?: boolean;
}) {
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [suggesting, setSuggesting] = useState(false);

  const patch = async (body: Record<string, unknown>) => {
    setErr(null);
    setStatus(null);
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/seo/calendar/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!res.ok) setErr(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Could not save.");
      else router.refresh();
    } catch {
      setErr("Network error while saving.");
    } finally {
      setSaving(false);
    }
  };

  const suggestBrief = async () => {
    setErr(null);
    setStatus(null);
    setSuggesting(true);
    try {
      const res = await fetch(`/api/admin/seo/calendar/${id}/brief`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { error?: string; filled?: string[] };
      if (!res.ok) setErr(data.error ?? "Could not suggest brief.");
      else {
        setStatus(data.filled?.length ? `Filled ${data.filled.length} empty brief field(s).` : "Brief already has all starter fields.");
        router.refresh();
      }
    } catch {
      setErr("Network error while suggesting brief.");
    } finally {
      setSuggesting(false);
    }
  };

  const label = "shrink-0 font-medium text-fg-muted";
  const b = (k: keyof CalendarBrief) => (v: unknown) => void patch({ brief: { [k]: v } });
  const hasCategoryOption = !category || categories.some((c) => c.slug === category);
  const sparseBrief = !brief.outline?.length || !brief.audience || !brief.intent;

  return (
    <div className="text-xs" aria-busy={saving || suggesting}>
      <Line
        name="Title"
        value={title}
        placeholder="Title"
        validate={(v) => (v.length < 5 ? "Title must be at least 5 characters." : v.trim().length > TITLE_MAX ? titleTooLong(v.trim().length) : null)}
        onSave={(v) => {
          if (v.startsWith("__ERR__:")) {
            setErr(v.slice(8));
            return;
          }
          void patch({ title: v });
        }}
        className="!text-base font-semibold !text-fg"
      />
      <div className="mt-2 grid gap-2 sm:grid-cols-3">
        <label className="flex items-center gap-2">
          <span className={label}>Cluster</span>
          <Line name="Cluster" value={cluster ?? ""} placeholder="—" onSave={(v) => void patch({ cluster: v || null })} />
        </label>
        <label className="flex items-center gap-2">
          <span className={label}>Category</span>
          <select aria-label="Category" value={category ?? ""} className={field} onChange={(e) => void patch({ category: e.target.value || null })}>
            <option value="">—</option>
            {!hasCategoryOption && category && <option value={category}>{category}</option>}
            {categories.map((c) => (
              <option key={c.slug} value={c.slug}>{c.label}</option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          <span className={label}>Owner</span>
          <select aria-label="Owner" value={ownerId ?? ""} className={field} onChange={(e) => void patch({ ownerId: e.target.value || null })}>
            <option value="">—</option>
            {owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </label>
      </div>
      <details className="mt-2 text-sm" open={!compact}>
        <summary className="flex cursor-pointer items-center justify-between gap-2 font-medium text-fg-muted hover:text-fg">
          <span>Brief</span>
          {!published && sparseBrief && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              loading={suggesting}
              onClick={(e) => {
                e.preventDefault();
                void suggestBrief();
              }}
            >
              Suggest starter brief
            </Button>
          )}
        </summary>
        <dl className="mt-3 grid grid-cols-1 items-start gap-x-4 gap-y-2 sm:grid-cols-[9rem_minmax(0,1fr)] [&>dt]:pt-1.5">
          <dt className={label}>Target keyword</dt><dd><Line name="Target keyword" value={brief.primaryKeyword ?? ""} placeholder="The search query it should rank for" onSave={b("primaryKeyword")} /></dd>
          <dt className={label}>Gap</dt><dd><Lines name="Gap" value={brief.gap ? [brief.gap] : []} placeholder="Why this article" onSave={(v) => b("gap")(v.join(" "))} /></dd>
          <dt className={label}>Format</dt>
          <dd>
            <select aria-label="Format" className={`${field} min-h-9`} value={brief.format ?? ""} onChange={(e) => b("format")(e.target.value)}>
              <option value="">Automatic (from the title and queries)</option>
              {WRITING_FORMATS.map((f) => (
                <option key={f.key} value={f.key} title={f.hint}>{f.label}</option>
              ))}
            </select>
          </dd>
          <dt className={label}>Audience</dt><dd><Line name="Audience" value={brief.audience ?? ""} placeholder="Who it's for" onSave={b("audience")} /></dd>
          <dt className={label}>Intent</dt><dd><Line name="Intent" value={brief.intent ?? ""} placeholder="informational, how-to…" onSave={b("intent")} /></dd>
          <dt className={label}>Queries</dt><dd><Line name="Queries" value={(brief.supportingQueries ?? []).join(", ")} placeholder="comma-separated" onSave={(v) => b("supportingQueries")(v.split(",").map((x) => x.trim()).filter(Boolean))} /></dd>
          <dt className={label}>Outline</dt><dd><Lines name="Outline" value={brief.outline ?? []} placeholder="One heading per line" onSave={b("outline")} /></dd>
          <dt className={label}>Code</dt><dd><Lines name="Code examples" value={brief.codeExamples ?? []} placeholder="One per line" onSave={b("codeExamples")} /></dd>
          <dt className={label}>Diagrams</dt><dd><Lines name="Diagrams" value={brief.diagrams ?? []} placeholder="One per line" onSave={b("diagrams")} /></dd>
          <dt className={label}>Reading time</dt><dd><Line name="Reading time (minutes)" value={brief.readingTimeMinutes ? String(brief.readingTimeMinutes) : ""} placeholder="minutes" onSave={(v) => b("readingTimeMinutes")(v ? Math.max(1, Math.min(120, Math.round(Number(v)) || 1)) : null)} /></dd>
          <dt className={label}>First-hand notes</dt><dd><Lines name="First-hand notes" value={brief.authorNotes ? brief.authorNotes.split("\n") : []} placeholder="What you built, ran or measured: real commands, versions, results, mistakes, opinions. The writer treats these as your own experience." onSave={(v) => b("authorNotes")(v.join("\n"))} /></dd>
          <dt className={label}>Notes</dt><dd><Lines name="Notes" value={brief.notes ? brief.notes.split("\n") : []} placeholder="Notes" onSave={(v) => b("notes")(v.join("\n"))} /></dd>
        </dl>
      </details>
      {status && <p role="status" className="mt-1 text-xs text-success">{status}</p>}
      {err && <p role="alert" className="mt-1 text-xs text-danger">{err}</p>}
    </div>
  );
}
