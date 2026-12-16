"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/form";
import type { Skill, SkillVersion } from "@/lib/seo-agent/skills";

type Preview = { decision: { status: string; reason: string | null }; block: string | null; rule: string; chars: number; version: number; agent: string };

const CHANGE: Record<SkillVersion["change"], string> = {
  backfill: "Recorded when history began",
  default: "Shipped default",
  create: "Added",
  update: "Edited",
  reset: "Reset to the default",
  rollback: "Rolled back",
};
const select = "min-h-9 max-w-full rounded-md border border-line-strong bg-surface px-2 text-sm text-fg";

async function send<T>(url: string, method: string, body?: unknown): Promise<{ data?: T; error?: string }> {
  try {
    const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = (await res.json().catch(() => ({}))) as T & { error?: string; issues?: string[]; reference?: string };
    if (res.ok) return { data };
    return { error: [data.error ?? `HTTP ${res.status}`, ...(data.issues ?? [])].join(" ") + (data.reference ? ` (ref ${data.reference})` : "") };
  } catch {
    return { error: "Network error." };
  }
}

/**
 * Version history, preview and rollback of one of the admin's skills (KAN-183, D-393), as an expandable section of its
 * card on Your skills: no tab, no extra page. Versions load when the section opens, a page at a time. Preview asks the
 * SEO agent's skill registry what an agent would receive (no model call). Roll back makes an earlier version current
 * again as a new version; a run already going on keeps the version it loaded.
 */
export function SkillHistory({ skill, agents }: { skill: Skill; agents: { key: string; label: string }[] }) {
  const router = useRouter();
  const [items, setItems] = useState<SkillVersion[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [agent, setAgent] = useState(agents[0]?.key ?? "");
  const [preview, setPreview] = useState<{ version: number; data?: Preview; error?: string } | null>(null);
  const base = `/api/admin/seo/skills/${skill.id}`;

  const load = async (before?: number) => {
    setBusy(true);
    const r = await send<{ items: SkillVersion[]; next: number | null }>(`${base}/versions${before ? `?before=${before}` : ""}`, "GET");
    setBusy(false);
    if (r.error || !r.data) return setMsg(r.error ?? "Could not load the versions.");
    setItems((cur) => [...(before ? (cur ?? []) : []), ...r.data!.items]);
    setNext(r.data.next);
  };
  const show = async (version: number) => {
    if (!agent) return;
    setPreview({ version });
    const r = await send<{ preview: Preview }>(`${base}/preview`, "POST", { agent, version });
    setPreview({ version, data: r.data?.preview, error: r.error });
  };
  const rollback = async (v: SkillVersion) => {
    if (!window.confirm(`Make version ${v.version} of ${skill.name} current again? It becomes version ${skill.version + 1}; runs already going on keep the version they loaded.`)) return;
    setBusy(true);
    setMsg(null);
    const r = await send<{ changed: boolean }>(`${base}/rollback`, "POST", { version: v.version, expectedVersion: skill.version });
    setBusy(false);
    if (r.error) return setMsg(r.error);
    setMsg(r.data?.changed ? `Rolled back to version ${v.version}.` : `Version ${v.version} already matches the current text.`);
    setItems(null);
    router.refresh();
  };

  return (
    <details
      className="mt-2"
      onToggle={(e) => {
        if ((e.currentTarget as HTMLDetailsElement).open && items === null && !busy) void load();
      }}
    >
      <summary className="cursor-pointer text-xs font-medium text-fg-muted">Versions, preview and roll back</summary>
      <div className="mt-2 grid gap-3">
        {agents.length > 0 && (
          <label className="grid gap-1 text-xs text-fg-subtle sm:max-w-md">
            Preview for agent
            <select className={select} value={agent} onChange={(e) => setAgent(e.target.value)}>
              {agents.map((a) => (
                <option key={a.key} value={a.key}>
                  {a.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {msg && (
          <p role="status" className="text-xs text-fg-muted">
            {msg}
          </p>
        )}
        {items === null ? (
          <p className="text-xs text-fg-subtle">{busy ? "Loading versions…" : ""}</p>
        ) : items.length === 0 ? (
          <p className="text-xs text-fg-subtle">No stored versions yet: the next change starts the history.</p>
        ) : (
          <ol className="grid gap-2">
            {items.map((v) => (
              <li key={v.version} className="rounded-md border border-line p-2">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-fg">v{v.version}</span>
                  <span className="text-fg-muted">
                    {CHANGE[v.change]}
                    {v.rolledBackFrom ? ` to v${v.rolledBackFrom}` : ""}
                  </span>
                  <span className="text-fg-subtle [overflow-wrap:anywhere]">
                    {new Date(v.createdAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}
                    {v.createdBy ? ` · ${v.createdBy}` : ""}
                  </span>
                  {v.current && <span className="rounded-full bg-green-50 px-2 py-0.5 font-semibold text-green-800 dark:bg-green-500/10 dark:text-green-300">Current</span>}
                  <span className="ml-auto flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="secondary" disabled={!agent} onClick={() => void show(v.version)}>
                      Preview
                    </Button>
                    {!v.current && v.version < skill.version && (
                      <Button type="button" size="sm" variant="secondary" loading={busy} onClick={() => void rollback(v)}>
                        Roll back
                      </Button>
                    )}
                  </span>
                </div>
                {preview?.version === v.version && (
                  <div className="mt-2 grid gap-1 text-xs" aria-live="polite">
                    {preview.error ? (
                      <p className="text-danger">{preview.error}</p>
                    ) : !preview.data ? (
                      <p className="text-fg-subtle">Asking the SEO agent…</p>
                    ) : (
                      <>
                        <p className="text-fg-muted">
                          {preview.data.agent}: <strong>{preview.data.decision.status.replace("_", " ")}</strong>
                          {preview.data.decision.reason ? `, ${preview.data.decision.reason}` : ""} · {preview.data.chars.toLocaleString("en")} characters
                        </p>
                        {preview.data.block && <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-md bg-surface-sunken p-2 text-fg [overflow-wrap:anywhere]">{preview.data.block}</pre>}
                      </>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
        {next !== null && (
          <span>
            <Button type="button" size="sm" variant="secondary" loading={busy} onClick={() => void load(next)}>
              Older versions
            </Button>
          </span>
        )}
      </div>
    </details>
  );
}
