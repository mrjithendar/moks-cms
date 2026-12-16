"use client";

import Link from "@/components/admin/AdminLink";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Button, buttonClass } from "@/components/ui/form";
import { ApiButton } from "./ApiButton";

export type ReviewComment = {
  text: string;
  at?: string;
  by?: string;
};

export type CalendarActionItem = {
  id: string;
  draft: "none" | "outline" | "writing" | "failed" | "ready" | "scheduled" | "published";
  postId: string | null;
  postPath: string | null;
  targetDate: string | null;
  targetTime: string | null;
  agentRunStep?: string | null;
  agentStartedAt?: string | null;
  reviewComments?: ReviewComment[];
  /** D-223: pushed from Git. The crew never writes or rewrites it: no Generate or Regenerate. */
  fromGit?: boolean;
  /** D-366: a Git article waiting with no images or checks yet: "Add images and check" starts them. */
  gitParked?: boolean;
  /** D-391: a failed draft whose research finished: "Resume from failed stage" reuses that research. */
  canResume?: boolean;
};

export type LinkablePostOption = { id: string; title: string; status: string; slug: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function send(url: string, method: string, body?: unknown) {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[]; note?: string | null; scheduled?: boolean; draftError?: string | null; draft?: unknown; unscheduled?: boolean };
  if (!res.ok) throw new Error([data.error ?? `HTTP ${res.status}`, ...(data.issues ?? [])].join(" "));
  return data;
}

const STEP_LABEL: Record<string, string> = {
  ground: "Grounding context",
  draft: "Writing & reviewing draft",
  validate: "Validating MDX & links",
  save: "Handing off to CMS",
};

/**
 * The actions on a calendar item, in the order a person works: generate the draft, improve it, open it, schedule it
 * (the post then publishes by itself at that time), unschedule, link a post written by hand, delete.
 */
export function CalendarActions({ item, linkablePosts = [], today }: { item: CalendarActionItem; linkablePosts?: LinkablePostOption[]; today?: string }) {
  const router = useRouter();
  const propDate = item.targetDate ?? "";
  const propTime = item.targetTime ?? "";
  const [prevSchedule, setPrevSchedule] = useState({ date: propDate, time: propTime });
  const [date, setDate] = useState(propDate);
  const [time, setTime] = useState(propTime);
  if (prevSchedule.date !== propDate || prevSchedule.time !== propTime) {
    setPrevSchedule({ date: propDate, time: propTime });
    setDate(propDate);
    setTime(propTime);
  }
  const [improving, setImproving] = useState(false);
  // D-346: rewrite chosen sections only. The headings are read from the draft when the form opens.
  const [rewriting, setRewriting] = useState(false);
  const [headings, setHeadings] = useState<string[] | null>(null);
  const [maxSections, setMaxSections] = useState(5);
  const [picked, setPicked] = useState<string[]>([]);
  const [sectionAsks, setSectionAsks] = useState("");
  const [asks, setAsks] = useState("");
  const [postQuery, setPostQuery] = useState("");
  const [selectedPostId, setSelectedPostId] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const published = item.draft === "published";
  const base = `/api/admin/seo/calendar/${item.id}`;

  const matchingPosts = useMemo(() => {
    const q = postQuery.trim().toLowerCase();
    if (!q) return linkablePosts.slice(0, 25);
    return linkablePosts.filter((p) => p.title.toLowerCase().includes(q) || p.slug.toLowerCase().includes(q) || p.id.toLowerCase().includes(q)).slice(0, 25);
  }, [linkablePosts, postQuery]);

  const resolvedPostId = selectedPostId || (UUID_RE.test(postQuery.trim()) ? postQuery.trim() : "");

  const run = async (what: string, fn: () => Promise<string>) => {
    setBusy(what);
    setMsg(null);
    try {
      setMsg({ ok: true, text: await fn() });
      router.refresh();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message || "Network error." });
    } finally {
      setBusy(null);
    }
  };
  const input = "min-h-9 rounded-md border border-line-strong bg-surface px-2 text-sm text-fg";

  return (
    <div className="mt-4 space-y-3 border-t border-line pt-4">
      <div className="flex flex-wrap items-center gap-2">
        {item.fromGit && item.gitParked && !published && (
          <ApiButton url={`${base}/git-prepare`} label="Add images and check" variant="primary" confirm="Add images to this article and run its checks? This uses the AI models (images, lab check, fact check)." />
        )}
        {item.fromGit && !published && <span className="text-sm text-fg-muted">Pushed from Git: change the file in the repository and push it again.</span>}
        {!item.fromGit && item.draft === "failed" && item.canResume && (
          <ApiButton
            url={`${base}/resume`}
            label="Resume from failed stage"
            variant="primary"
            confirm="Resume drafting from the stage that failed? The finished research is reused when nothing it was based on has changed; otherwise it runs again."
          />
        )}
        {!item.fromGit && ["none", "outline", "failed"].includes(item.draft) && (
          <ApiButton url={`${base}/draft`} label={item.draft === "failed" ? "Generate again" : "Generate draft"} variant="primary" confirm={item.draft === "none" ? undefined : "Start the SEO agent on this draft?"} />
        )}
        {!item.fromGit && (item.draft === "ready" || item.draft === "scheduled" || item.draft === "failed") && item.postId && (
          <Button type="button" size="sm" variant={improving ? "secondary" : "primary"} aria-expanded={improving} onClick={() => setImproving((v) => !v)}>
            Regenerate with comments
          </Button>
        )}
        {!item.fromGit && item.draft === "ready" && item.postId && (
          <Button
            type="button"
            size="sm"
            variant={rewriting ? "secondary" : "ghost"}
            aria-expanded={rewriting}
            onClick={() => {
              const open = !rewriting;
              setRewriting(open);
              setPicked([]);
              if (open)
                void fetch(`${base}/sections`)
                  .then((r) => r.json() as Promise<{ headings?: string[]; max?: number }>)
                  .then((d) => {
                    setHeadings(d.headings ?? []);
                    setMaxSections(d.max ?? 5);
                  })
                  .catch(() => setHeadings([]));
            }}
          >
            Rewrite sections
          </Button>
        )}
        {item.postId && !published && <Link className={buttonClass("secondary", "sm")} href={`/admin/posts/${item.postId}`}>Open draft</Link>}
        {published && item.postPath && <Link className={buttonClass("secondary", "sm")} href={item.postPath} target="_blank" rel="noopener">View post</Link>}
        {published && item.postId && <Link className={buttonClass("ghost", "sm")} href={`/admin/posts/${item.postId}`}>Edit post</Link>}
        {published && <Link className={buttonClass("ghost", "sm")} href="/admin/calendar?pshow=strategies&panels=planner,promotion#promotion">Promote</Link>}
        {published && <Link className={buttonClass("ghost", "sm")} href="/admin/calendar?vshow=unreviewed&panels=planner,review#review-queue">Review / optimize</Link>}
        {item.draft === "writing" && (
          <span className="text-sm text-violet-700 dark:text-violet-300">
            The SEO agent is writing the draft{item.agentRunStep ? ` (${STEP_LABEL[item.agentRunStep] ?? item.agentRunStep})` : ""}. This page refreshes automatically when it finishes.
          </span>
        )}
        <span className="flex-1" />
        <ApiButton url={base} method="DELETE" label="Delete" variant="ghost" confirm={item.postId ? "Move this item to the trash? Its topic and its article go too; a published article leaves the site until restored (Topics → More → Trash, or Posts → Trash)." : "Move this item and its topic to the trash? Restore from Topics → More → Trash."} />
      </div>

      {improving && (
        <form
          className="grid gap-2 rounded-lg border border-line bg-surface-muted p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run("improve", async () => {
              const r = await send(`${base}/improve`, "POST", asks.trim() ? { comments: asks.trim() } : {});
              setImproving(false);
              setAsks("");
              return r.unscheduled
                ? "Regenerating with your comments. The post is held while rewriting and will re-schedule automatically when ready."
                : "Regenerating with your comments. The revised draft replaces the current one when ready.";
            });
          }}
        >
          {item.reviewComments && item.reviewComments.length > 0 && (
            <div className="rounded-md border border-line bg-surface px-2.5 py-2 text-xs text-fg-muted">
              <p className="font-medium text-fg">Previous regeneration comments ({item.reviewComments.length}):</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {item.reviewComments.slice(-5).map((c, idx) => (
                  <li key={idx}>
                    {c.text}
                    {c.by ? <span className="text-fg-subtle"> — {c.by}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <label className="grid gap-1 text-sm font-medium text-fg">
            Comments for regeneration <span className="font-normal text-fg-subtle">(saved &amp; applied by the agent)</span>
            <textarea className={`${input} min-h-20 py-2`} maxLength={1500} value={asks} onChange={(e) => setAsks(e.target.value)} placeholder="e.g. add a troubleshooting section, verify kubectl output against the cluster, shorten the introduction" />
          </label>
          <p className="text-xs text-fg-subtle">
            The agent researches the topic again with your comments and previous notes (<code className="font-mono">content_research_agent_flow</code>), revises the article from that research (<code className="font-mono">draft_topic_flow</code>) and adds any missing images.
            {item.targetDate ? " Once the regenerated draft is ready, it will auto-schedule for its planned publish slot." : ""}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" loading={busy === "improve"}>Regenerate article</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setImproving(false)}>Cancel</Button>
          </div>
        </form>
      )}

      {rewriting && (
        <form
          className="grid gap-2 rounded-lg border border-line bg-surface-muted p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!picked.length) return;
            void run("sections", async () => {
              await send(`${base}/sections`, "POST", { headings: picked, ...(sectionAsks.trim() ? { instructions: sectionAsks.trim() } : {}) });
              setRewriting(false);
              setSectionAsks("");
              return `Rewriting ${picked.length === 1 ? "1 section" : `${picked.length} sections`}. The rest of the draft stays as it is; a section you edit meanwhile is not replaced.`;
            });
          }}
        >
          <fieldset className="grid gap-1 text-sm">
            <legend className="font-medium text-fg">
              Sections to rewrite <span className="font-normal text-fg-subtle">(up to {maxSections})</span>
            </legend>
            {headings === null && <p className="text-xs text-fg-subtle">Reading the draft…</p>}
            {headings?.length === 0 && <p className="text-xs text-fg-subtle">The draft has no sections (H2 headings) to rewrite.</p>}
            {headings?.map((h) => (
              <label key={h} className="flex min-h-9 items-center gap-2 text-fg">
                <input
                  type="checkbox"
                  checked={picked.includes(h)}
                  disabled={!picked.includes(h) && picked.length >= maxSections}
                  onChange={(e) => setPicked((p) => (e.target.checked ? [...p, h] : p.filter((x) => x !== h)))}
                />
                <span className="break-words">{h}</span>
              </label>
            ))}
          </fieldset>
          <label className="grid gap-1 text-sm font-medium text-fg">
            What to change <span className="font-normal text-fg-subtle">(optional)</span>
            <textarea className={`${input} min-h-16 py-2`} maxLength={1500} value={sectionAsks} onChange={(e) => setSectionAsks(e.target.value)} placeholder="e.g. add a runnable example, explain the failure mode, cite the release notes" />
          </label>
          <p className="text-xs text-fg-subtle">
            The writer rewrites only these sections from the item&apos;s research (<code className="font-mono">draft_topic_flow</code>). Your title, search fields and every other section stay as you left them, and a section you edit while it is being written is not replaced.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" loading={busy === "sections"} disabled={!picked.length}>Rewrite {picked.length || ""} {picked.length === 1 ? "section" : "sections"}</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setRewriting(false)}>Cancel</Button>
          </div>
        </form>
      )}

      {!published && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!date) return;
            void run("schedule", async () => {
              const r = await send(`${base}/schedule`, "POST", { date, time: time || null });
              if (r.scheduled) return `Scheduled. The post publishes by itself on ${date} at ${time || "09:00"} IST.`;
              return [r.note, r.draftError ?? (r.draft ? "The draft is being generated." : null)].filter(Boolean).join(" ");
            });
          }}
        >
          <label className="grid gap-1 text-xs font-medium text-fg-muted">
            Publish date
            <input type="date" required min={today} className={input} value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="grid gap-1 text-xs font-medium text-fg-muted">
            Time (IST)
            <input type="time" className={input} value={time} onChange={(e) => setTime(e.target.value)} title="India Standard Time; 09:00 when empty" />
          </label>
          <Button type="submit" size="sm" variant="secondary" loading={busy === "schedule"} disabled={!date}>
            {item.draft === "scheduled" ? "Reschedule" : "Schedule"}
          </Button>
          {item.targetDate && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              loading={busy === "unschedule"}
              onClick={() =>
                void run("unschedule", async () => {
                  await send(`${base}/schedule`, "DELETE");
                  setDate("");
                  setTime("");
                  return item.draft === "scheduled" ? "Unscheduled. The post is a draft again." : "Date cleared.";
                })
              }
            >
              Unschedule
            </Button>
          )}
        </form>
      )}

      {item.draft === "none" && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!resolvedPostId) return;
            void run("link", async () => {
              await send(base, "PATCH", { postId: resolvedPostId });
              setPostQuery("");
              setSelectedPostId("");
              return "Linked.";
            });
          }}
        >
          <label className="grid gap-1 text-xs font-medium text-fg-muted">
            Or link an existing post
            <input
              type="search"
              className={`${input} w-64 max-w-full`}
              value={postQuery}
              onChange={(e) => {
                setPostQuery(e.target.value);
                setSelectedPostId("");
              }}
              placeholder="Search title, slug or paste post id"
            />
          </label>
          {linkablePosts.length > 0 && (
            <label className="grid gap-1 text-xs font-medium text-fg-muted">
              Matching post
              <select
                aria-label="Choose existing post to link"
                className={`${input} max-w-72`}
                value={selectedPostId}
                onChange={(e) => setSelectedPostId(e.target.value)}
              >
                <option value="">Select a post ({matchingPosts.length})…</option>
                {matchingPosts.map((p) => (
                  <option key={p.id} value={p.id}>
                    [{p.status}] {p.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          <Button type="submit" size="sm" variant="secondary" loading={busy === "link"} disabled={!resolvedPostId}>
            Link
          </Button>
        </form>
      )}

      {msg && (
        <p role={msg.ok ? "status" : "alert"} className={`text-sm ${msg.ok ? "text-fg-muted" : "text-red-700 dark:text-red-300"}`}>
          {msg.text}
        </p>
      )}
    </div>
  );
}
