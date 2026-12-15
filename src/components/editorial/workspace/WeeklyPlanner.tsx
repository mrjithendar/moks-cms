"use client";

import Link from "@/components/admin/AdminLink";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type DragEvent, type ReactNode } from "react";
import { PILL_TONES } from "@/components/admin/ui";
import { buttonClass } from "@/components/ui/form";

export type PlannerItem = {
  key: string;
  calendarId: string;
  title: string;
  date: string;
  time: string | null;
  label: string;
  tone: keyof typeof PILL_TONES;
  movable: boolean;
  href: string;
};

export type PlannerDay = { date: string; weekday: string; day: string; today: boolean; outside?: boolean; past?: boolean; weekend?: boolean };

const PREF = "moks.calendar.planner";
type Pref = { view?: "week" | "month" };
const readPref = (): Pref => {
  try {
    return JSON.parse(window.localStorage.getItem(PREF) ?? "{}") as Pref;
  } catch {
    return {};
  }
};
const writePref = (p: Pref) => {
  try {
    window.localStorage.setItem(PREF, JSON.stringify({ ...readPref(), ...p }));
  } catch {
    /* private mode: the preference is not kept */
  }
};

/** A stage's colour as the chip's left edge and the legend's dot (the same tones as its label). */
const EDGE: Record<keyof typeof PILL_TONES, string> = {
  success: "border-l-success",
  info: "border-l-info",
  warning: "border-l-warning",
  danger: "border-l-danger",
  accent: "border-l-accent",
  neutral: "border-l-line-strong",
  quiet: "border-l-line",
};
const DOT: Record<keyof typeof PILL_TONES, string> = {
  success: "bg-success",
  info: "bg-info",
  warning: "bg-warning",
  danger: "bg-danger",
  accent: "bg-accent",
  neutral: "bg-fg-subtle",
  quiet: "bg-line-strong",
};

/** Monday first, as the planner's weeks (planner-range). */
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** The toolbar's controls share one height (buttonClass "sm" is min-h-9). */
const CONTROL = "min-h-9 rounded-[var(--radius-control)] border border-line-strong bg-surface px-2 text-sm text-fg";
const SEGMENT = "inline-flex min-h-9 items-center justify-center px-3 text-sm font-semibold transition-colors focus-visible:relative focus-visible:z-10";

/**
 * Calendar → the weekly planner (D-305): a week (or a month) of dated items, today marked, with their time and status.
 * Dragging an item to another day changes its date only (POST …/date), never schedules or drafts it; an item whose post
 * is scheduled or live does not move here (Reschedule, in its details). Without a mouse (keyboard, phone), an item's
 * Move button picks the new day from a date field and does the same. "+" on a day opens Add Topic with that date. On a
 * phone the days stack as an agenda. Week or month is kept in this browser. Since D-315 it is a page of its own
 * (Calendar → Planner), so it no longer collapses.
 *
 * Layout (2026-12-15): one toolbar (the range's title; Previous, Today, Next; Go to; Week | Month as one toggle), the
 * rules and the stages' colours under it, then the days: today outlined, weekends tinted, a count on each day with
 * items, each item a compact chip with its time, title and stage colour, and a hint on an empty day.
 */
export function WeeklyPlanner({
  view,
  days,
  items,
  title,
  query,
  prev,
  next,
  today,
  timeZone,
  rules,
  connection,
}: {
  view: "week" | "month";
  days: PlannerDay[];
  items: PlannerItem[];
  title: string;
  /** The page's address without week and view, kept on every planner link. */
  query: string;
  prev: string;
  next: string;
  today: string;
  timeZone: string;
  rules: string;
  /** Where the dates also live (the connected calendar), drawn under the planner's rules. */
  connection?: ReactNode;
}) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  /** The item whose Move date field is open (the keyboard and touch way to move it). */
  const [moving, setMoving] = useState<string | null>(null);

  const href = (over: { week?: string; view?: "week" | "month" }) => {
    const q = new URLSearchParams(query);
    const v = over.view ?? view;
    if (v !== "week") q.set("view", v);
    const week = over.week ?? days.find((d) => !d.outside)?.date;
    if (week) q.set("week", week);
    return `?${q.toString()}#planner`;
  };

  useEffect(() => {
    const p = readPref();
    if (p.view && p.view !== view && !new URLSearchParams(window.location.search).has("view")) router.replace(href({ view: p.view }), { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Each day's items, earliest first (an item with no time last). */
  const byDay = useMemo(() => {
    const m = new Map<string, PlannerItem[]>();
    for (const i of items) m.set(i.date, [...(m.get(i.date) ?? []), i]);
    for (const list of m.values()) list.sort((a, b) => (a.time ?? "99:99").localeCompare(b.time ?? "99:99"));
    return m;
  }, [items]);
  const inRange = items.filter((i) => days.some((d) => d.date === i.date && !d.outside)).length;
  /** The stages on show, once each, for the legend. */
  const legend = useMemo(() => [...new Map(items.map((i) => [i.label, i.tone] as const)).entries()], [items]);

  const move = async (item: PlannerItem, date: string) => {
    if (date === item.date) return;
    setBusy(item.key);
    setMsg(null);
    try {
      const res = await fetch(`/api/admin/seo/calendar/${item.calendarId}/date`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ date }) });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) setMsg({ ok: false, text: `“${item.title}” was not moved: ${data.error ?? `HTTP ${res.status}`}` });
      else {
        setMsg({ ok: true, text: `“${item.title}” moved to ${date}. Only its date changed.` });
        setMoving(null);
        router.refresh();
      }
    } catch {
      setMsg({ ok: false, text: "Network error." });
    } finally {
      setBusy(null);
    }
  };

  const onDrop = (e: DragEvent, date: string) => {
    e.preventDefault();
    setOver(null);
    const key = e.dataTransfer.getData("text/x-calendar-item");
    const item = items.find((i) => i.key === key);
    if (item) void move(item, date);
  };

  const addOn = (date: string) => {
    const panel = document.getElementById("add-item") as HTMLDetailsElement | null;
    if (panel) panel.open = true;
    window.dispatchEvent(new CustomEvent("calendar:prefill-date", { detail: { date } }));
  };

  const setView = (v: "week" | "month") => {
    if (v === view) return;
    writePref({ view: v });
    router.push(href({ view: v }), { scroll: false });
  };

  const month = view === "month";
  return (
    <section id="planner" aria-labelledby="planner-h" className="mb-8 rounded-xl border border-line bg-surface shadow-sm">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 sm:px-5">
        <div className="mr-auto min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">{month ? "Month" : "Week"}</p>
          <h2 id="planner-h" className="text-lg font-semibold text-fg">
            {title}
          </h2>
          <p className="text-xs text-fg-muted">
            {inRange === 0 ? "Nothing dated" : `${inRange} ${inRange === 1 ? "item" : "items"}`} this {month ? "month" : "week"}
          </p>
        </div>
        <nav aria-label="Planner dates" className="flex flex-wrap items-center gap-2">
          <div className="inline-flex">
            <Link prefetch={false} className={`${buttonClass("secondary", "sm")} rounded-r-none`} href={href({ week: prev })} scroll={false} aria-label={month ? "Previous month" : "Previous week"}>
              <span aria-hidden="true">‹</span> Previous
            </Link>
            <Link prefetch={false} className={`${buttonClass("secondary", "sm")} -ml-px rounded-none`} href={href({ week: today })} scroll={false}>
              Today
            </Link>
            <Link prefetch={false} className={`${buttonClass("secondary", "sm")} -ml-px rounded-l-none`} href={href({ week: next })} scroll={false} aria-label={month ? "Next month" : "Next week"}>
              Next <span aria-hidden="true">›</span>
            </Link>
          </div>
          <label className="flex items-center gap-1.5 text-sm text-fg-muted">
            <span>Go to</span>
            <input type="date" className={CONTROL} defaultValue={days.find((d) => !d.outside)?.date} onChange={(e) => e.target.value && router.push(href({ week: e.target.value }), { scroll: false })} />
          </label>
          <div role="group" aria-label="View" className="inline-flex overflow-hidden rounded-[var(--radius-control)] border border-line-strong">
            {(["week", "month"] as const).map((v, n) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => setView(v)}
                className={`${SEGMENT} ${n ? "border-l border-line-strong" : ""} ${view === v ? "bg-accent text-on-accent" : "bg-surface text-fg hover:bg-surface-muted"}`}
              >
                {v === "week" ? "Week" : "Month"}
              </button>
            ))}
          </div>
        </nav>
      </div>

      <div className="px-4 py-3 sm:px-5">
        <p className="text-xs text-fg-subtle">
          Times in {timeZone}. {rules} Drag an item to another day, or use its Move button, to change its date; that never schedules or drafts it.
        </p>
        {connection && <p className="mt-1 text-xs text-fg-subtle">{connection}</p>}
        {legend.length > 0 && (
          <ul aria-label="Stages" className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-fg-muted">
            {legend.map(([label, tone]) => (
              <li key={label} className="flex items-center gap-1.5">
                <span aria-hidden="true" className={`h-2 w-2 rounded-full ${DOT[tone]}`} />
                {label}
              </li>
            ))}
          </ul>
        )}
        <p role="status" aria-live="polite" className={`text-sm ${msg ? "mt-2" : ""} ${msg?.ok ? "text-success" : "text-danger"}`}>
          {msg?.text}
        </p>

        {/* Month: the weekdays once, over the columns (each day still says its weekday on a phone). */}
        {month && (
          <div aria-hidden="true" className="mt-3 hidden grid-cols-7 gap-2 md:grid">
            {WEEKDAYS.map((w, n) => (
              <span key={w} className={`px-2 text-xs font-semibold uppercase tracking-wide ${n >= 5 ? "text-fg-subtle" : "text-fg-muted"}`}>
                {w}
              </span>
            ))}
          </div>
        )}
        <ol className={`mt-3 grid grid-cols-1 gap-2 md:grid-cols-7 ${month ? "md:mt-1" : ""}`}>
          {days.map((d) => {
            const mine = byDay.get(d.date) ?? [];
            const canAdd = d.date >= today;
            const tone = d.today ? "border-accent bg-accent-soft/40 ring-1 ring-accent" : d.weekend ? "border-line bg-surface-muted" : "border-line bg-surface";
            return (
              <li
                key={d.date}
                aria-label={`${d.weekday} ${d.day}${d.today ? ", today" : ""}${mine.length ? `, ${mine.length} ${mine.length === 1 ? "item" : "items"}` : ""}`}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes("text/x-calendar-item")) {
                    e.preventDefault();
                    setOver(d.date);
                  }
                }}
                onDragLeave={() => setOver((o) => (o === d.date ? null : o))}
                onDrop={(e) => onDrop(e, d.date)}
                className={`flex min-w-0 flex-col rounded-lg border p-2 transition-shadow ${tone} ${over === d.date ? "ring-2 ring-accent" : ""} ${d.outside ? "opacity-55" : ""} ${month ? "md:min-h-28" : "md:min-h-44"} ${month && !mine.length ? "hidden md:flex" : ""}`}
              >
                <div className="flex items-center gap-1.5">
                  <span className={`text-xs font-semibold ${d.today ? "text-accent-text" : d.past ? "text-fg-subtle" : "text-fg-muted"}`}>
                    <span className={month ? "md:hidden" : ""}>{d.weekday} </span>
                    {d.day}
                  </span>
                  {d.today && <span className="rounded-full bg-accent px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-on-accent">Today</span>}
                  {mine.length > 0 && (
                    <span className="rounded-full bg-surface-sunken px-1.5 py-px text-[11px] font-semibold tabular-nums text-fg-muted" aria-hidden="true">
                      {mine.length}
                    </span>
                  )}
                  {canAdd && (
                    <button
                      type="button"
                      className="ml-auto inline-flex h-7 w-7 items-center justify-center rounded-md text-base leading-none text-fg-muted hover:bg-surface-sunken hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
                      aria-label={`Add a topic on ${d.date}`}
                      title="Add a topic on this day"
                      onClick={() => addOn(d.date)}
                    >
                      +
                    </button>
                  )}
                </div>
                {mine.length > 0 ? (
                  <ul className="mt-1.5 space-y-1.5">
                    {mine.map((i) => (
                      <li
                        key={i.key}
                        draggable={i.movable && busy === null}
                        onDragStart={(e) => {
                          e.dataTransfer.setData("text/x-calendar-item", i.key);
                          e.dataTransfer.effectAllowed = "move";
                        }}
                        aria-busy={busy === i.key || undefined}
                        className={`rounded-md border border-l-4 border-line bg-surface px-2 py-1.5 text-xs shadow-xs ${EDGE[i.tone]} ${i.movable ? "cursor-grab active:cursor-grabbing" : ""} ${busy === i.key ? "opacity-50" : ""}`}
                      >
                        <div className="flex items-center gap-1.5 text-fg-subtle">
                          {i.time && <span className="font-semibold tabular-nums text-fg-muted">{i.time}</span>}
                          <span className={`truncate rounded-full px-1.5 py-px text-[11px] font-semibold ring-1 ring-inset ${PILL_TONES[i.tone]}`}>{i.label}</span>
                        </div>
                        <Link prefetch={false} href={i.href} scroll={false} className="mt-0.5 line-clamp-3 block font-medium text-fg hover:underline [overflow-wrap:anywhere]" title={i.title}>
                          {i.title}
                        </Link>
                        {i.movable &&
                          (moving === i.key ? (
                            <div className="mt-1 flex flex-wrap items-center gap-1 text-fg-muted">
                              <span aria-hidden="true">Move to</span>
                              <input
                                type="date"
                                autoFocus
                                min={today}
                                defaultValue={i.date}
                                disabled={busy !== null}
                                aria-label={`New date for “${i.title}”`}
                                className="min-h-7 rounded border border-line-strong bg-surface px-1 text-xs text-fg"
                                onChange={(e) => e.target.value && void move(i, e.target.value)}
                                onKeyDown={(e) => e.key === "Escape" && setMoving(null)}
                              />
                              <button type="button" className="rounded px-1 text-fg-muted underline hover:text-fg" onClick={() => setMoving(null)}>
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button type="button" className="mt-1 rounded text-[11px] text-fg-subtle underline-offset-2 hover:text-fg hover:underline" aria-label={`Move “${i.title}” to another day`} onClick={() => setMoving(i.key)}>
                              Move
                            </button>
                          ))}
                      </li>
                    ))}
                  </ul>
                ) : (
                  !d.outside && <p className={`mt-1.5 text-[11px] ${over === d.date ? "text-accent-text" : "text-fg-subtle"}`}>{over === d.date ? "Drop to move here" : d.past ? "Nothing" : "Nothing planned"}</p>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}
