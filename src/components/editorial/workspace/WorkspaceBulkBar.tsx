"use client";

import Link from "@/components/admin/AdminLink";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { buttonClass } from "@/components/ui/form";
import { retryCallOf, runEach, type ItemResult, type RetryTarget } from "./retry";

type Option = { value: string; label: string };
type Picked = RetryTarget & { postStatus: string | null };
type BulkAction = "validate" | "schedule" | "category" | "author" | "retry" | "archive";

const LABEL: Record<BulkAction, string> = {
  validate: "Validate",
  schedule: "Schedule",
  category: "Assign category",
  author: "Assign author",
  retry: "Retry eligible failures",
  archive: "Archive",
};

/**
 * Calendar → bulk actions on the selected rows of the list (D-306). Each runs through the route a row's own action
 * uses, so no approval, quality or concurrency check is skipped: validate and schedule go to the topics' bulk route
 * (only the topics each applies to; the others are counted as skipped), category and author to the calendar item's
 * PATCH, a retry to the failed step's own route, archive to the topic's archive (published topics only). It asks first
 * with the count and shows each item's result.
 */
export function WorkspaceBulkBar({ listId, categories, authors }: { listId: string; categories: Option[]; authors: Option[] }) {
  const router = useRouter();
  const [picked, setPicked] = useState<Picked[]>([]);
  const [total, setTotal] = useState(0);
  const [action, setAction] = useState<BulkAction>("validate");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const [results, setResults] = useState<ItemResult[]>([]);

  useEffect(() => {
    const list = document.getElementById(listId);
    if (!list) return;
    const read = () => {
      const boxes = [...list.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-key]')];
      setTotal(boxes.length);
      setPicked(
        boxes
          .filter((b) => b.checked)
          .map((b) => ({
            key: b.dataset.key!,
            title: b.dataset.title ?? "",
            calendarId: b.dataset.calendar || null,
            topicId: b.dataset.topic || null,
            stage: b.dataset.stage ?? "",
            pipelineState: b.dataset.pipeline || null,
            postStatus: b.dataset.post || null,
          })),
      );
    };
    read();
    list.addEventListener("change", read);
    return () => list.removeEventListener("change", read);
  }, [listId]);

  const selectAll = (on: boolean) => {
    const list = document.getElementById(listId);
    list?.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-key]').forEach((b) => (b.checked = on));
    list?.dispatchEvent(new Event("change"));
  };

  if (!total) return null;

  const needsValue = action === "category" || action === "author";
  const options = action === "category" ? categories : authors;

  const run = async () => {
    if (!picked.length || (needsValue && !value)) return;
    const what = needsValue ? `${LABEL[action].toLowerCase()} “${options.find((o) => o.value === value)?.label ?? value}” for` : `${LABEL[action].toLowerCase()}`;
    if (!window.confirm(`${needsValue ? `Set ${what}` : `${LABEL[action]}:`} ${picked.length} selected item(s)? Items this does not apply to are skipped.`)) return;
    setBusy(true);
    setSummary(null);
    setResults([]);
    try {
      if (action === "validate" || action === "schedule") {
        const topics = picked.filter((p) => p.topicId);
        const skipped = picked.filter((p) => !p.topicId).map((p) => ({ title: p.title, ok: false, text: "Skipped: it has no topic." }));
        if (!topics.length) {
          setResults(skipped);
          setSummary("None of the selected items has a topic.");
          return;
        }
        const res = await fetch("/api/admin/editorial/topics/bulk", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ids: topics.map((t) => t.topicId) }) });
        const data = (await res.json().catch(() => ({}))) as { error?: string; done?: number; skipped?: number; failed?: string[]; href?: string };
        if (!res.ok) setSummary(data.error ?? `HTTP ${res.status}`);
        else {
          setSummary(`${action === "validate" ? "Validation" : "Scheduling"} started for ${data.done ?? 0}; ${(data.skipped ?? 0) + skipped.length} skipped (the action does not apply to them).`);
          setResults([...skipped, ...(data.failed ?? []).map((f) => ({ title: f.split(":")[0] ?? "", ok: false, text: f }))]);
          if (data.href) setSummary((s) => `${s} Open the run: ${data.href}`);
        }
      } else {
        const call = (p: Picked) => {
          if (action === "retry") return retryCallOf(p);
          if (action === "archive") return p.topicId && p.stage === "published" ? { url: `/api/admin/editorial/topics/${p.topicId}`, body: { action: "archive" }, okText: "Archived." } : null;
          if (!p.calendarId) return null;
          return { url: `/api/admin/seo/calendar/${p.calendarId}`, method: "PATCH" as const, body: action === "category" ? { category: value } : { ownerId: value }, okText: "Updated." };
        };
        const out = await runEach(picked, call);
        setResults(out);
        setSummary(`${out.filter((r) => r.ok).length} of ${out.length} done.`);
      }
      router.refresh();
    } finally {
      setBusy(false);
    }
  };

  const select = "min-h-8 rounded-md border border-line-strong bg-surface px-2 text-xs text-fg";
  const href = summary?.match(/(\/admin\/crewai\/runs[^\s]*)$/)?.[1];
  return (
    <div className="mb-3 rounded-lg border border-line bg-surface-muted px-3 py-2" role="region" aria-label="Bulk actions">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <label className="flex items-center gap-1.5 font-medium text-fg">
          <input type="checkbox" checked={picked.length > 0 && picked.length === total} onChange={(e) => selectAll(e.target.checked)} aria-label="Select every row on this page" />
          {picked.length ? `${picked.length} selected` : "Select all"}
        </label>
        {picked.length > 0 && (
          <>
            <select className={select} value={action} onChange={(e) => (setAction(e.target.value as BulkAction), setValue(""))} aria-label="Bulk action">
              {(Object.keys(LABEL) as BulkAction[]).map((a) => (
                <option key={a} value={a}>
                  {LABEL[a]}
                </option>
              ))}
            </select>
            {needsValue && (
              <select className={`${select} max-w-48`} value={value} onChange={(e) => setValue(e.target.value)} aria-label={action === "category" ? "Category" : "Author"}>
                <option value="">{action === "category" ? "Choose a category" : "Choose an author"}</option>
                {options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            )}
            <button type="button" className={buttonClass("primary", "sm")} disabled={busy || (needsValue && !value)} onClick={run}>
              {busy ? "Working…" : `Apply to ${picked.length}`}
            </button>
          </>
        )}
      </div>
      {summary && (
        <p role="status" className="mt-2 text-xs text-fg">
          {href ? summary.replace(` Open the run: ${href}`, "") : summary}{" "}
          {href && (
            <Link className="link" href={href}>
              Open the run
            </Link>
          )}
        </p>
      )}
      {results.length > 0 && (
        <ul className="mt-1 max-h-48 space-y-0.5 overflow-y-auto text-xs">
          {results.map((r, i) => (
            <li key={i} className={r.ok ? "text-success" : "text-fg-muted"}>
              <span className="font-medium">{r.title}</span>: {r.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
