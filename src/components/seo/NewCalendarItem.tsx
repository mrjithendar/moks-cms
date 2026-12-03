"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/form";

type CategoryOption = { slug: string; label: string };

export function NewCalendarItem({ categories = [], today }: { categories?: CategoryOption[]; today?: string }) {
  const router = useRouter();
  const titleRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const input = "min-h-9 w-full rounded-md border border-line-strong bg-surface px-2 text-sm text-fg";

  useEffect(() => {
    const onPrefill = (e: Event) => {
      const detail = (e as CustomEvent<{ date?: string }>).detail;
      if (detail?.date) {
        setDate(detail.date);
        document.getElementById("add-calendar-item")?.scrollIntoView({ behavior: "smooth", block: "center" });
        setTimeout(() => titleRef.current?.focus(), 200);
      }
    };
    window.addEventListener("calendar:prefill-date", onPrefill);
    return () => window.removeEventListener("calendar:prefill-date", onPrefill);
  }, []);

  return (
    <form
      id="add-calendar-item"
      className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr]"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        setMsg(null);
        try {
          const res = await fetch("/api/admin/seo/calendar", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              title,
              ...(category ? { category } : {}),
              ...(date ? { targetDate: date, ...(time ? { targetTime: time } : {}) } : {}),
              ...(notes ? { notes } : {}),
            }),
          });
          const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[]; draft?: unknown; draftError?: string };
          if (!res.ok) setMsg({ ok: false, text: [data.error, ...(data.issues ?? [])].filter(Boolean).join(" ") });
          else {
            setTitle("");
            setCategory("");
            setDate("");
            setTime("");
            setNotes("");
            setMsg({ ok: true, text: data.draftError ?? (data.draft ? "Added. Draft and featured image are being generated, and the post will auto-schedule for your chosen slot." : "Added.") });
            router.refresh();
          }
        } catch {
          setMsg({ ok: false, text: "Network error." });
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className="grid gap-1 text-xs text-fg-subtle">
        Title
        <input ref={titleRef} required minLength={5} maxLength={200} className={input} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Article title (at least 5 characters)" />
      </label>
      <label className="grid gap-1 text-xs text-fg-subtle">
        Category (optional)
        <select className={input} value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">Choose category…</option>
          {categories.map((c) => (
            <option key={c.slug} value={c.slug}>{c.label}</option>
          ))}
        </select>
      </label>
      <label className="grid gap-1 text-xs text-fg-subtle">
        Planned date &amp; time (IST, optional)
        <span className="flex gap-2">
          <input type="date" min={today} className={input} value={date} onChange={(e) => { setDate(e.target.value); if (!e.target.value) setTime(""); }} />
          <input type="time" aria-label="Target time (IST)" title={date ? "Optional time of day, India Standard Time" : "Choose a date first"} className={`${input} max-w-28`} value={time} disabled={!date} onChange={(e) => setTime(e.target.value)} />
        </span>
      </label>
      <label className="grid gap-1 text-xs text-fg-subtle sm:col-span-3">
        Notes
        <textarea className={`${input} min-h-20 py-2`} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Angle, target audience, or first-hand observations to include" />
      </label>
      <div className="flex items-center gap-3 sm:col-span-3">
        <Button type="submit" size="sm" loading={busy}>Add to calendar</Button>
        {msg && <span role={msg.ok ? "status" : "alert"} className={`text-xs ${msg.ok ? "text-fg-muted" : "text-red-700 dark:text-red-300"}`}>{msg.text}</span>}
      </div>
    </form>
  );
}
