"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { buttonClass } from "@/components/ui/form";
import { retryCallOf, runEach, type ItemResult, type RetryTarget } from "./retry";

type Action = { id: string; label: string; confirm: string; url?: string };

const ACTIONS: Action[] = [
  { id: "discovery", label: "Run Topic Discovery", url: "/api/admin/editorial/discovery/run", confirm: "Look for new topics in every discovery source now?" },
  { id: "validation", label: "Run Topic Validation", url: "/api/admin/editorial/validation/run", confirm: "Have the Editorial Strategist validate the new topics now?" },
  { id: "selection", label: "Run Scheduling", url: "/api/admin/editorial/selection/run", confirm: "Rank the valid topics and give the best (as many as Topic ranking → At most per run allows) calendar dates now?" },
  { id: "retry", label: "Retry Eligible Failed Workflows", confirm: "" },
];

/**
 * Calendar → Run Automation (D-305): the three discovery flows and a retry of every eligible failure, each after a
 * confirmation. The flows start on the SEO agent, never in the web pod; the answer links the run it started.
 */
export function RunAutomationMenu() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; href?: string; results?: ItemResult[] } | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  const retryAll = async () => {
    const res = await fetch("/api/admin/editorial/workspace?status=failed&size=100", { cache: "no-store" });
    const data = (await res.json().catch(() => ({}))) as { rows?: RetryTarget[]; total?: number; error?: string };
    if (!res.ok) return setMsg({ ok: false, text: data.error ?? `HTTP ${res.status}` });
    const eligible = (data.rows ?? []).filter((r) => retryCallOf(r));
    if (!eligible.length) return setMsg({ ok: true, text: "No failed item can be retried automatically. Failed checks need a fix in the editor; failed publications are retried by the publisher." });
    const more = (data.total ?? 0) > 100 ? " (the first 100 failed items were looked at)" : "";
    if (!window.confirm(`Retry ${eligible.length} failed item(s)${more}? Drafts are written again and images asked for again; nothing is published.`)) return;
    const results = await runEach(eligible, retryCallOf);
    const ok = results.filter((r) => r.ok).length;
    setMsg({ ok: ok === results.length, text: `Retried ${ok} of ${results.length}.`, results });
    router.refresh();
  };

  const run = async (a: Action) => {
    setOpen(false);
    if (a.url && !window.confirm(a.confirm)) return;
    setBusy(a.id);
    setMsg(null);
    try {
      if (!a.url) return await retryAll();
      const res = await fetch(a.url, { method: "POST", headers: { "Content-Type": "application/json" } });
      const data = (await res.json().catch(() => ({}))) as { error?: string; href?: string };
      const href = typeof data.href === "string" && data.href.startsWith("/") ? data.href : undefined;
      setMsg(res.ok ? { ok: true, text: `${a.label}: started.`, href } : { ok: false, text: data.error ?? `HTTP ${res.status}` });
      if (res.ok) router.refresh();
    } catch {
      setMsg({ ok: false, text: "Network error." });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div ref={ref} className="relative inline-flex flex-col gap-1">
      <button type="button" className={buttonClass("secondary")} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} disabled={busy !== null}>
        {busy ? "Running…" : "Run Automation"}
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div role="menu" aria-label="Run Automation" className="absolute right-0 top-full z-20 mt-1 w-64 max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-surface p-1 shadow-lg">
          {ACTIONS.map((a) => (
            <button key={a.id} type="button" role="menuitem" className="block w-full rounded-md px-3 py-2 text-left text-sm text-fg hover:bg-surface-muted focus:bg-surface-muted focus:outline-none" onClick={() => run(a)}>
              {a.label}
            </button>
          ))}
        </div>
      )}
      {msg && (
        <div role="status" className={`max-w-xs text-xs ${msg.ok ? "text-success" : "text-danger"}`}>
          {msg.text}
          {msg.href && (
            <>
              {" "}
              <a className="underline" href={msg.href}>
                Open the run
              </a>
            </>
          )}
          {msg.results && msg.results.some((r) => !r.ok) && (
            <ul className="mt-1 list-disc pl-4 text-fg-muted">
              {msg.results.filter((r) => !r.ok).slice(0, 8).map((r, i) => (
                <li key={i} className="[overflow-wrap:anywhere]">
                  {r.title}: {r.text}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
