"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/form";

type Option = { value: string; label: string };

/**
 * Bulk triage bar for the calendar list: listens to item checkbox events (`calendar:bulk-toggle`) and runs bulk
 * category/owner updates (`PATCH /api/admin/seo/calendar/{id}`) or bulk deletions (`DELETE /api/admin/seo/calendar/{id}`).
 */
export function CalendarBulkBar({
  visibleIds,
  categories,
  owners,
}: {
  visibleIds: string[];
  categories: Option[];
  owners: Option[];
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<string[]>([]);
  const [category, setCategory] = useState("");
  const [ownerId, setOwnerId] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const activeSelected = selected.filter((id) => visibleIds.includes(id));

  useEffect(() => {
    const onToggle = (e: Event) => {
      const { id, checked } = (e as CustomEvent<{ id: string; checked: boolean }>).detail;
      setSelected((prev) => (checked ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((x) => x !== id)));
    };
    window.addEventListener("calendar:bulk-toggle", onToggle);
    return () => window.removeEventListener("calendar:bulk-toggle", onToggle);
  }, []);

  const broadcast = (ids: string[]) => {
    setSelected(ids);
    window.dispatchEvent(new CustomEvent("calendar:bulk-sync", { detail: { ids } }));
  };

  if (!visibleIds.length) return null;

  const allSelected = activeSelected.length > 0 && activeSelected.length === visibleIds.length;
  const selectCls = "min-h-8 rounded-md border border-line-strong bg-surface px-2 text-xs text-fg";

  const runBatch = async (what: string, fn: (id: string) => Promise<Response>) => {
    setBusy(what);
    setMsg(null);
    let ok = 0;
    let failed = 0;
    let limited = 0;
    // One at a time (KAN-104): all at once, more than the route's rate limit (30 a minute for deletes) came back 429
    // and the message still read "Updated N item(s)". On a 429 the rest are left selected-out and counted as not done.
    for (const [i, id] of activeSelected.entries()) {
      try {
        const res = await fn(id);
        if (res.ok) ok++;
        else if (res.status === 429) {
          limited = activeSelected.length - i;
          break;
        } else failed++;
      } catch {
        failed++;
      }
    }
    setBusy(null);
    broadcast([]);
    setCategory("");
    setOwnerId("");
    const parts = [`Updated ${ok} item(s)`, failed ? `${failed} failed` : "", limited ? `${limited} not done: too many changes in a minute, select them again in a minute` : ""].filter(Boolean);
    setMsg({ ok: failed === 0 && limited === 0, text: `${parts.join("; ")}.` });
    router.refresh();
  };

  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-muted px-3 py-2 text-xs">
      <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-fg-muted">
        <input
          type="checkbox"
          checked={allSelected}
          onChange={(e) => broadcast(e.target.checked ? [...visibleIds] : [])}
          className="h-4 w-4 rounded border-line-strong text-accent focus:ring-accent"
        />
        {activeSelected.length > 0 ? `${activeSelected.length} selected` : "Select all"}
      </label>

      {activeSelected.length > 0 && (
        <>
          <span className="text-fg-subtle" aria-hidden="true">|</span>
          <select aria-label="Bulk category" className={selectCls} value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">Set category…</option>
            {categories.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            loading={busy === "category"}
            disabled={!category || busy !== null}
            onClick={() =>
              void runBatch("category", (id) =>
                fetch(`/api/admin/seo/calendar/${id}`, {
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ category }),
                }),
              )
            }
          >
            Apply
          </Button>

          {owners.length > 0 && (
            <>
              <select aria-label="Bulk owner" className={selectCls} value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
                <option value="">Set owner…</option>
                {owners.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                loading={busy === "owner"}
                disabled={!ownerId || busy !== null}
                onClick={() =>
                  void runBatch("owner", (id) =>
                    fetch(`/api/admin/seo/calendar/${id}`, {
                      method: "PATCH",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ ownerId }),
                    }),
                  )
                }
              >
                Apply
              </Button>
            </>
          )}

          <span className="flex-1" />
          <Button
            type="button"
            size="sm"
            variant="ghost"
            loading={busy === "delete"}
            disabled={busy !== null}
            onClick={() => {
              if (!window.confirm(`Move ${activeSelected.length} selected item(s) to the trash? Their topics and articles go too, published ones included (they leave the site). Restore from Topics → More → Trash or Posts → Trash.`)) return;
              void runBatch("delete", (id) => fetch(`/api/admin/seo/calendar/${id}`, { method: "DELETE" }));
            }}
          >
            Delete selected
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => broadcast([])}>Clear</Button>
        </>
      )}

      {msg && <span role={msg.ok ? "status" : "alert"} className={`ml-auto ${msg.ok ? "text-fg-muted" : "text-red-700 dark:text-red-300"}`}>{msg.text}</span>}
    </div>
  );
}
