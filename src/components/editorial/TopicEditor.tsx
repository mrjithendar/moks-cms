"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/form";
import { TITLE_MAX } from "@/lib/editorial/titles";
import { TitleLength } from "./TitleLength";

/**
 * Topics → Edit (D-196): a person rewrites a topic that is not on the calendar (an invalid one, typically), then
 * validates it again (the Editorial Strategist looks at the new words; valid → scheduled and drafted at once) or marks
 * it valid (scheduled and drafted now, with the reason kept). Save only keeps the words.
 * D-213 (KAN-63): also the target keyword, the category and the angle.
 */
export function TopicEditor({ id, title, description, keyword = "", category = "", angle = "", categories = [] }: { id: string; title: string; description: string; keyword?: string; category?: string; angle?: string; categories?: { slug: string; label: string }[] }) {
  const router = useRouter();
  const [t, setT] = useState(title);
  const [d, setD] = useState(description);
  const [kw, setKw] = useState(keyword);
  const [cat, setCat] = useState(category);
  const [ang, setAng] = useState(angle);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; href?: string } | null>(null);
  const input = "min-h-9 w-full rounded-md border border-line-strong bg-surface px-2 text-sm text-fg";
  // D-280: a new title takes the post's 110 characters; a longer one stored before the limit may stay while other fields change.
  const titleOk = t.trim().length >= 5 && (t === title || t.trim().length <= TITLE_MAX);

  const send = async (then: "validate" | "valid" | "save") => {
    if (busy) return;
    if (then === "valid" && !window.confirm("Count this topic as valid, give it a calendar date and start its draft now?")) return;
    setBusy(then);
    setMsg(null);
    try {
      const res = await fetch(`/api/admin/editorial/topics/${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "edit", title: t, description: d, keyword: kw, category: cat || null, angle: ang, then, ...(then === "valid" && reason.trim() ? { reason: reason.trim() } : {}) }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[]; href?: string };
      if (!res.ok) setMsg({ ok: false, text: [data.error ?? `HTTP ${res.status}`, ...(data.issues ?? [])].join(" ") });
      else {
        setMsg({ ok: true, text: then === "save" ? "Saved." : then === "valid" ? "Marked valid: scheduling and drafting started." : "Saved and sent to validation.", href: data.href });
        router.refresh();
      }
    } catch {
      setMsg({ ok: false, text: "Network error." });
    } finally {
      setBusy(null);
    }
  };

  return (
    <details className="w-full text-sm">
      <summary className="cursor-pointer text-fg-muted underline">Edit</summary>
      <div className="mt-2 grid gap-2">
        <label className="grid gap-1 text-xs text-fg-subtle">
          Title
          <input className={input} required minLength={5} value={t} onChange={(e) => setT(e.target.value)} aria-invalid={t.trim().length > TITLE_MAX} />
          <TitleLength value={t} />
        </label>
        <label className="grid gap-1 text-xs text-fg-subtle">
          Description
          <textarea className={`${input} min-h-20 py-2`} maxLength={2000} value={d} onChange={(e) => setD(e.target.value)} placeholder="What the article should cover, for whom, and from which angle" />
        </label>
        <span className="grid gap-2 sm:grid-cols-2">
          <label className="grid gap-1 text-xs text-fg-subtle">
            Target keyword
            <input className={input} maxLength={120} value={kw} onChange={(e) => setKw(e.target.value)} placeholder="The search query it should rank for" />
          </label>
          <label className="grid grid-cols-[minmax(0,1fr)] gap-1 text-xs text-fg-subtle">
            Category
            <select className={input} value={cat} onChange={(e) => setCat(e.target.value)}>
              <option value="">No category</option>
              {categories.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.label}
                </option>
              ))}
              {cat && !categories.some((c) => c.slug === cat) && <option value={cat}>{cat}</option>}
            </select>
          </label>
        </span>
        <label className="grid gap-1 text-xs text-fg-subtle">
          Angle
          <input className={input} maxLength={300} value={ang} onChange={(e) => setAng(e.target.value)} placeholder="What makes this article different" />
        </label>
        <label className="grid gap-1 text-xs text-fg-subtle">
          Reason (for Mark valid, optional)
          <input className={input} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        <span className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" loading={busy === "validate"} disabled={!titleOk} onClick={() => send("validate")}>
            Save and validate again
          </Button>
          <Button type="button" size="sm" variant="secondary" loading={busy === "valid"} disabled={!titleOk} onClick={() => send("valid")}>
            Save and mark valid
          </Button>
          <Button type="button" size="sm" variant="ghost" loading={busy === "save"} disabled={!titleOk} onClick={() => send("save")}>
            Save
          </Button>
          {msg && (
            <span role={msg.ok ? "status" : "alert"} className={`text-xs ${msg.ok ? "text-fg-muted" : "text-danger-strong"}`}>
              {msg.text}
              {msg.href && (
                <>
                  {" "}
                  <a className="underline" href={msg.href}>
                    run
                  </a>
                </>
              )}
            </span>
          )}
        </span>
      </div>
    </details>
  );
}
