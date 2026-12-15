"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type DragEvent, type ReactNode } from "react";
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

export type PlannerDay = { date: string; weekday: string; day: string; today: boolean; outside?: boolean };

const PREF = "moks.calendar.planner";
type Pref = { collapsed?: boolean; view?: "week" | "month" };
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

/**
 * Calendar → the weekly planner (D-305): a week (or a month) of dated items, today marked, with their time and status.
 * Dragging an item to another day changes its date only (POST …/date), never schedules or drafts it; an item whose post
 * is scheduled or live does not move here (Reschedule, in its details). "+" on a day opens Add Topic with that date.
 * On a phone the days stack as an agenda. Collapsed or open, and week or month, are kept in this browser.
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
  const [collapsed, setCollapsed] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);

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
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the preference is only in this browser
    if (p.collapsed) setCollapsed(true);
    if (p.view && p.view !== view && !new URLSearchParams(window.location.search).has("view")) router.replace(href({ view: p.view }), { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);


  const toggle = () => {
    setCollapsed((c) => {
      writePref({ collapsed: !c });
      return !c;
    });
  };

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

  return (
    <section id="planner" aria-labelledby="planner-h" className="mb-8 rounded-xl border border-line bg-surface p-4 shadow-sm sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="planner-h" className="mr-auto text-lg font-semibold text-fg">
          {view === "week" ? "Week" : "Month"} of {title}
        </h2>
        <button type="button" className={buttonClass("ghost", "sm")} aria-expanded={!collapsed} aria-controls="planner-body" onClick={toggle}>
          {collapsed ? "Show planner" : "Hide planner"}
        </button>
      </div>
      {!collapsed && (
        <div id="planner-body" className="mt-3">
          <div className="flex flex-wrap items-center gap-2">
            <Link className={buttonClass("secondary", "sm")} href={href({ week: prev })} scroll={false} aria-label={view === "week" ? "Previous week" : "Previous month"}>
              ‹ Previous
            </Link>
            <Link className={buttonClass("secondary", "sm")} href={href({ week: today })} scroll={false}>
              Today
            </Link>
            <Link className={buttonClass("secondary", "sm")} href={href({ week: next })} scroll={false} aria-label={view === "week" ? "Next week" : "Next month"}>
              Next ›
            </Link>
            <label className="flex items-center gap-1 text-xs text-fg-muted">
              <span>Go to</span>
              <input
                type="date"
                className="min-h-8 rounded-md border border-line-strong bg-surface px-2 text-xs text-fg"
                defaultValue={days.find((d) => !d.outside)?.date}
                onChange={(e) => e.target.value && router.push(href({ week: e.target.value }), { scroll: false })}
              />
            </label>
            <label className="flex items-center gap-1 text-xs text-fg-muted">
              <span>View</span>
              <select
                className="min-h-8 rounded-md border border-line-strong bg-surface px-2 text-xs text-fg"
                value={view}
                onChange={(e) => {
                  const v = e.target.value === "month" ? "month" : "week";
                  writePref({ view: v });
                  router.push(href({ view: v }), { scroll: false });
                }}
              >
                <option value="week">Week</option>
                <option value="month">Month</option>
              </select>
            </label>
          </div>
          <p className="mt-2 text-xs text-fg-subtle">
            Times in {timeZone}. {rules} Drag an item to another day to change its date; that never schedules or drafts it.
          </p>
          {connection && <p className="mt-1 text-xs text-fg-subtle">{connection}</p>}
          {msg && (
            <p role="status" className={`mt-2 text-sm ${msg.ok ? "text-success" : "text-danger"}`}>
              {msg.text}
            </p>
          )}
          <ol className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-7">
            {days.map((d) => {
              const mine = items.filter((i) => i.date === d.date);
              return (
                <li
                  key={d.date}
                  aria-label={`${d.weekday} ${d.date}${d.today ? ", today" : ""}`}
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes("text/x-calendar-item")) {
                      e.preventDefault();
                      setOver(d.date);
                    }
                  }}
                  onDragLeave={() => setOver((o) => (o === d.date ? null : o))}
                  onDrop={(e) => onDrop(e, d.date)}
                  className={`min-w-0 rounded-lg border p-2 ${d.today ? "border-accent bg-accent-soft/40" : "border-line"} ${over === d.date ? "ring-2 ring-accent" : ""} ${d.outside ? "opacity-60" : ""} ${view === "month" && !mine.length ? "hidden md:block" : ""}`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className={`text-xs font-semibold ${d.today ? "text-accent-text" : "text-fg-muted"}`}>
                      {d.weekday} {d.day}
                      {d.today && <span className="sr-only"> (today)</span>}
                    </span>
                    {d.date >= today && (
                      <button type="button" className="rounded px-1.5 text-sm text-fg-muted hover:bg-surface-muted hover:text-fg" aria-label={`Add a topic on ${d.date}`} onClick={() => addOn(d.date)}>
                        +
                      </button>
                    )}
                  </div>
                  {mine.length > 0 && (
                    <ul className="mt-1 space-y-1">
                      {mine.map((i) => (
                        <li
                          key={i.key}
                          draggable={i.movable && busy === null}
                          onDragStart={(e) => {
                            e.dataTransfer.setData("text/x-calendar-item", i.key);
                            e.dataTransfer.effectAllowed = "move";
                          }}
                          className={`rounded-md border border-line bg-surface px-2 py-1 text-xs ${i.movable ? "cursor-grab" : ""} ${busy === i.key ? "opacity-50" : ""}`}
                        >
                          <Link href={i.href} scroll={false} className="block font-medium text-fg hover:underline [overflow-wrap:anywhere]">
                            {i.title}
                          </Link>
                          <span className="mt-0.5 flex flex-wrap items-center gap-1 text-fg-subtle">
                            {i.time && <span>{i.time}</span>}
                            <span className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${PILL_TONES[i.tone]}`}>{i.label}</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
}
