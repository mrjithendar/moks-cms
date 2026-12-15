"use client";

import { LocalTime } from "@/components/LocalTime";
import { LinkSuggestions } from "@/components/seo/LinkSuggestions";

import dynamic from "next/dynamic";
import Link from "@/components/admin/AdminLink";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { CoverImagePicker } from "@/components/admin/CoverImagePicker";
import { ReadinessChecklist, type ChecklistData } from "@/components/editorial/ReadinessChecklist";
import type { GenerateOptions } from "@/components/admin/media-gen/generate-options";
import { CustomJsonLdField } from "@/components/admin/editor/CustomJsonLdField";
import { autoHideClass, editorBarOffset, Panel, PanelPart, PreviewDialog, RevisionsPanel, SaveIndicator, SearchPreview, SocialPreview, useAutoHideBar, useBarHeight, useWideEditor, type SaveState } from "@/components/admin/editor/EditorChrome";
import { SeoSuggest } from "@/components/admin/editor/SeoSuggest";
import { PublishChecklistDialog, SeoAnalysisPanel } from "@/components/admin/editor/SeoAnalysis";
import { useLiveAnalysis } from "@/components/admin/editor/useLiveAnalysis";
import { Alert, Button, buttonClass, Field, Input, Select, Textarea } from "@/components/ui/form";
import { sectionHeadings } from "@/components/admin/media-gen/enhancement";
import { isoToIstInput, istInputToIso } from "@/lib/ist";
import { sourcesToText, textToSources } from "@/lib/source-lines";
import { DESCRIPTION_LENGTH, metaDescriptionCount, SEO_TITLE_MAX, seoTitleCount, summaryCount } from "@/lib/seo/field-limits";
import type { PostFormValue } from "@/lib/post-form";
import {
  autosavePostAction,
  checkSlugAction,
  discardAutosaveAction,
  listPostRevisionsAction,
  loadLatestPostAction,
  loadPostRevisionAction,
  savePostAction,
  trashPostAction,
  type SaveIntent,
} from "./actions";

export type { PostFormValue };

// Browser-only: Tiptap needs the DOM.
const BlockEditor = dynamic(() => import("@/components/admin/editor/BlockEditor").then((m) => m.BlockEditor), {
  ssr: false,
  loading: () => <div className="min-h-[480px] animate-pulse rounded-2xl border border-line bg-surface-muted" />,
});

const TYPES: Record<PostFormValue["collection"], { value: string; label: string }[]> = {
  blog: [
    { value: "tutorial", label: "Tutorial" },
    { value: "analysis", label: "Analysis" },
    { value: "opinion", label: "Opinion" },
    { value: "curated", label: "Curated summary" },
  ],
  news: [
    { value: "news", label: "News" },
    { value: "analysis", label: "Analysis" },
  ],
  projects: [{ value: "project", label: "Project" }],
};

const slugify = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").slice(0, 80);
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const localKey = (userId: string, id: string | null) => `editor:${userId}:post:${id ?? "new"}`;

export type Autosaved = { value: PostFormValue; savedAt: string; baseVersion: number } | null;

/**
 * The post editor. The committed version (what readers see when published) only changes on
 * Save draft / Publish / Update; edits in between are autosaved as this user's working copy
 * (server-side for existing posts, browser storage for new ones) and offered for recovery.
 */
export function PostEditor({
  id,
  initial,
  version: initialVersion = 1,
  autosaved = null,
  userId,
  authorName,
  categories,
  imageGeneration,
  canPin = false,
  notes,
}: {
  /**
   * What the crew and the checks say about this post (AI draft notes, lab re-verification, command output blocks; the
   * edit page passes them). With the readiness checklist they head the settings column on a wide screen, and sit
   * under the title on a phone or tablet instead of pushing the title a screen down (D-335).
   */
  notes?: ReactNode;
  id: string | null;
  initial: PostFormValue;
  version?: number;
  autosaved?: Autosaved;
  userId: string;
  authorName: string;
  categories: { slug: string; label: string }[];
  imageGeneration: GenerateOptions;
  /** Admins pin posts (D-128); for authors the pin is shown read-only and saved unchanged. */
  canPin?: boolean;
}) {
  const router = useRouter();
  const [v, setV] = useState<PostFormValue>(initial);
  const [committed, setCommitted] = useState<PostFormValue>(initial);
  const [version, setVersion] = useState(initialVersion);
  const [sources, setSources] = useState(sourcesToText(initial.sources));
  const [slugTouched, setSlugTouched] = useState(Boolean(id));
  const [slugAvailable, setSlugAvailable] = useState<boolean | null>(null);
  const [substantive, setSubstantive] = useState(false);
  const [state, setState] = useState<SaveState>({ kind: "saved" });
  const [issues, setIssues] = useState<string[]>([]);
  /** A draft was saved but is not ready to publish yet. */
  const [todo, setTodo] = useState<string[]>([]);
  const [conflict, setConflict] = useState<{ version: number; savedAt: string } | null>(null);
  /** The save the duplicate check refused, when this admin may save it anyway (lib/post-duplicates.ts). */
  const [duplicate, setDuplicate] = useState<SaveIntent | null>(null);
  const [recovery, setRecovery] = useState<Autosaved>(() => (autosaved && !same(autosaved.value, initial) ? autosaved : null));
  const [localDismissed, setLocalDismissed] = useState(false);
  const [openedAt] = useState(() => Date.now());
  const [focus, setFocus] = useState(false);
  const [preview, setPreview] = useState(false);
  const [editorKey, setEditorKey] = useState(0);
  const busy = useRef(false);
  // Live SEO and readability analysis (D-134): debounced, off the keystroke path; Publish shows it as a checklist.
  const [prepublish, setPrepublish] = useState(false);
  // D-192: a calendar post's publication requirements; Publish is disabled only by what this save cannot fix.
  const [readiness, setReadiness] = useState<ChecklistData | null>(null);
  const analysisSource = useMemo(() => ({ ...v, id }), [v, id]);
  const analysis = useLiveAnalysis(analysisSource);

  const current: PostFormValue = useMemo(() => ({ ...v, sources: textToSources(sources) }), [v, sources]);
  const dirty = !same(current, committed);
  const set = <K extends keyof PostFormValue>(k: K, value: PostFormValue[K]) => setV((p) => ({ ...p, [k]: value }));
  const context = `posts/${v.collection}/${v.slug || "draft"}`;
  const publicPath = `/${v.collection}/${v.slug}`;
  const isLive = committed.status === "published";
  const isScheduled = committed.status === "scheduled";
  const futureDate = Boolean(v.publishedAt && Date.parse(v.publishedAt) > openedAt + 30_000);

  // Browser copy for new posts (and as a last resort when the server cannot be reached), read once on open.
  const storedLocal = useSyncExternalStore(
    () => () => {},
    () => {
      try {
        return localStorage.getItem(localKey(userId, id));
      } catch {
        return null;
      }
    },
    () => null,
  );
  const hydrated = useSyncExternalStore(() => () => {}, () => true, () => false);
  // Freeze the first value read after hydration: later writes are this session's own autosaves.
  const [initialLocal, setInitialLocal] = useState<string | null | undefined>(undefined);
  if (hydrated && initialLocal === undefined) setInitialLocal(storedLocal);
  const localRecovery = useMemo(() => {
    const raw = initialLocal;
    if (!raw || localDismissed) return null;
    try {
      const saved = JSON.parse(raw) as PostFormValue;
      return same(saved, initial) ? null : saved;
    } catch {
      return null;
    }
  }, [initialLocal, localDismissed, initial]);

  // Debounced autosave of the working copy.
  useEffect(() => {
    if (!dirty) return;
    const t = window.setTimeout(async () => {
      try {
        localStorage.setItem(localKey(userId, id), JSON.stringify(current));
      } catch {
        /* storage unavailable */
      }
      if (!id || busy.current) return;
      setState({ kind: "autosaving" });
      const r = await autosavePostAction(id, version, current).catch(() => null);
      setState(r?.ok ? { kind: "autosaved", at: r.savedAt } : { kind: "error", message: r && !r.ok ? r.error : "Autosave failed — you may be offline. Your changes are kept in this browser." });
    }, 2500);
    return () => window.clearTimeout(t);
  }, [current, dirty, id, version, userId]);

  // Warn before leaving with uncommitted changes.
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  // Live permalink check.
  useEffect(() => {
    if (!SLUG.test(v.slug)) return;
    const t = window.setTimeout(() => void checkSlugAction(v.collection, v.slug, id).then((r) => setSlugAvailable(r.available)), 400);
    return () => window.clearTimeout(t);
  }, [v.slug, v.collection, id]);

  const commit = useCallback(
    async (intent: SaveIntent, overwriteVersion?: number, allowDuplicate = false) => {
      if (busy.current) return;
      busy.current = true;
      setState({ kind: "saving" });
      setIssues([]);
      setTodo([]);
      setDuplicate(null);
      const payload: PostFormValue = {
        ...current,
        updatedAt: substantive && isLive ? new Date().toISOString() : current.updatedAt,
        canonicalUrl: current.canonicalUrl || null,
        sponsor: current.sponsored ? current.sponsor : null,
      };
      const r = await savePostAction(id, payload, intent, overwriteVersion ?? (id ? version : undefined), allowDuplicate ? { allowDuplicate: true } : undefined).catch(() => null);
      busy.current = false;
      if (!r) return setState({ kind: "error", message: "Could not reach the server. Your changes are kept in this browser; try again." });
      if (!r.ok) {
        if (r.conflict) setConflict(r.conflict);
        if (r.duplicate?.canOverride) setDuplicate(intent);
        setIssues(r.issues ?? []);
        return setState({ kind: "error", message: r.error });
      }
      const saved: PostFormValue = { ...payload, status: r.status as PostFormValue["status"], publishedAt: r.publishedAt ?? payload.publishedAt };
      setV(saved);
      setCommitted(saved);
      setVersion(r.version);
      setConflict(null);
      setSubstantive(false);
      setRecovery(null);
      try {
        localStorage.removeItem(localKey(userId, id));
      } catch {
        /* ignore */
      }
      setTodo(r.warnings ?? []);
      setState({ kind: "saved", at: r.savedAt, message: r.message });
      if (!id) router.replace(`/admin/posts/${r.id}`);
    },
    [current, id, version, substantive, isLive, router, userId],
  );

  // Ctrl/⌘ S saves.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void commit("save");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [commit]);

  function load(value: PostFormValue) {
    setV(value);
    setSources(sourcesToText(value.sources));
    setEditorKey((k) => k + 1);
  }

  async function loadLatest() {
    if (!id) return;
    try {
      localStorage.setItem(localKey(userId, id), JSON.stringify(current)); // keep the user's version recoverable
    } catch {
      /* ignore */
    }
    const latest = await loadLatestPostAction(id);
    load(latest.value);
    setCommitted(latest.value);
    setVersion(latest.version);
    setConflict(null);
    setState({ kind: "saved", message: "Loaded the latest version. Your edits are kept as a browser recovery copy." });
  }

  async function trash() {
    if (!id || !window.confirm("Move this post to the trash? It disappears from the site and can be restored from Posts → Trash.")) return;
    const r = await trashPostAction(id);
    if (r.ok) router.push("/admin/posts");
    else setState({ kind: "error", message: r.error });
  }

  const barHidden = useAutoHideBar();
  const [barRef, barHeight] = useBarHeight<HTMLDivElement>();
  const wide = useWideEditor() && !focus;
  const checks = (id && !isLive) || notes ? (
    <div className="space-y-3 [&>*]:!mb-0">
      {id && !isLive && <ReadinessChecklist query={{ postId: id }} mode={futureDate ? "schedule" : "publish_now"} onLoad={setReadiness} reloadKey={version} />}
      {notes}
    </div>
  ) : null;
  const primary = isLive ? "Update" : futureDate ? (isScheduled ? "Update schedule" : "Schedule…") : "Publish";
  const primaryIntent: SaveIntent = isLive ? "save" : "publish";

  return (
    <div data-editor-focus={focus || undefined} className={focus ? "fixed inset-0 z-50 overflow-y-auto bg-canvas" : ""} style={editorBarOffset(barHidden, barHeight)}>
      {/* Top bar (slides away while scrolling down, back on scroll up) */}
      <div ref={barRef} className={`sticky top-[calc(var(--spacing-chrome)+var(--admin-menu-bar,0px))] z-20 -mx-4 mb-6 flex flex-wrap items-center gap-2 border-b border-line bg-canvas px-4 py-2 sm:mx-0 sm:rounded-b-xl sm:border sm:border-t-0 sm:px-3 [[data-editor-focus]_&]:top-0 ${focus ? "mx-0" : ""} ${autoHideClass(barHidden)}`}>
        <Link href="/admin/posts" className="inline-flex min-h-10 items-center rounded-lg px-2 text-sm font-medium text-fg-muted hover:bg-surface-sunken hover:text-fg"
          onClick={(e) => { if (dirty && !window.confirm("You have unsaved changes. Leave anyway? (They are autosaved as a recovery copy.)")) e.preventDefault(); }}>
          ← Posts
        </Link>
        <SaveIndicator state={state} dirty={dirty} status={committed.status} />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button type="button" variant="ghost" onClick={() => setFocus((f) => !f)} aria-pressed={focus} title="Distraction-free writing">{focus ? "Exit focus" : "Focus"}</Button>
          <Button type="button" variant="secondary" onClick={() => setPreview(true)}>Preview</Button>
          {!isLive && <Button type="button" variant="secondary" onClick={() => commit("save")} disabled={state.kind === "saving"}>{isScheduled ? "Save" : "Save draft"}</Button>}
          <span title={primaryIntent === "publish" && readiness?.blockedForEditor ? (readiness.hint ?? undefined) : undefined}>
            <Button type="button" onClick={() => {
              // Publish and Schedule first show the pre-publish checklist (warn-only); Update saves straight away.
              if (primaryIntent === "publish") return setPrepublish(true);
              void commit(primaryIntent);
            }} disabled={state.kind === "saving" || (primaryIntent === "publish" && Boolean(readiness?.blockedForEditor))}>{primary}</Button>
          </span>
          {!focus && <a href="#post-settings" className={`${buttonClass("ghost")} xl:hidden`}>Settings ↓</a>}
        </div>
      </div>

      <div className={`grid grid-cols-[minmax(0,1fr)] gap-8 ${focus ? "mx-auto max-w-3xl px-4 pb-16" : "xl:grid-cols-[minmax(0,1fr)_340px]"}`}>
        <div className="min-w-0 space-y-4">
          {recovery && (
            <Alert tone="info">
              You have autosaved changes from <LocalTime iso={recovery.savedAt} />{recovery.baseVersion < version ? ", based on an older version of this post" : ""}.{" "}
              <button type="button" className="font-semibold underline" onClick={() => { load(recovery.value); setRecovery(null); }}>Restore them</button>{" · "}
              <button type="button" className="underline" onClick={() => { if (id) void discardAutosaveAction(id); setRecovery(null); }}>Discard</button>
            </Alert>
          )}
          {!recovery && localRecovery && (
            <Alert tone="info">
              This browser has unsaved changes from an earlier session.{" "}
              <button type="button" className="font-semibold underline" onClick={() => { load(localRecovery); setLocalDismissed(true); }}>Restore them</button>{" · "}
              <button type="button" className="underline" onClick={() => { try { localStorage.removeItem(localKey(userId, id)); } catch { /* ignore */ } setLocalDismissed(true); }}>Discard</button>
            </Alert>
          )}
          {conflict && (
            <Alert>
              Someone saved a newer version at <LocalTime iso={conflict.savedAt} />.{" "}
              <button type="button" className="font-semibold underline" onClick={loadLatest}>Load the latest version</button>{" · "}
              <button type="button" className="underline" onClick={() => window.confirm("Replace the newer version with yours? It stays in the revision history.") && commit(isLive ? "save" : "save", conflict.version)}>Overwrite with mine</button>
            </Alert>
          )}
          {issues.length > 0 && (
            <Alert>
              <ul className="list-disc pl-5">{issues.map((i) => <li key={i}>{i}</li>)}</ul>
              {duplicate && (
                <p className="mt-2">
                  <button type="button" className="font-semibold underline"
                    onClick={() => window.confirm("Save it anyway? Two posts with the same title or meta description compete with each other in search results. Your name is recorded with this save.") && commit(duplicate, undefined, true)}>
                    {duplicate === "publish" ? (futureDate ? "Schedule this copy anyway" : "Publish this copy anyway") : "Update this copy anyway"}
                  </button>
                </p>
              )}
            </Alert>
          )}
          {todo.length > 0 && issues.length === 0 && (
            <Alert tone="info">
              <p className="font-semibold">Draft saved. Fix these before publishing:</p>
              <ul className="mt-1 list-disc pl-5">{todo.map((i) => <li key={i}>{i}</li>)}</ul>
            </Alert>
          )}
          {isLive && dirty && <p className="text-sm text-warning">Changes are not public until you click Update.</p>}

          <label htmlFor="title" className="sr-only">Title</label>
          <textarea id="title" rows={1} value={v.title} maxLength={110} placeholder="Add title"
            onChange={(e) => { set("title", e.target.value.replace(/\n/g, " ")); if (!slugTouched) set("slug", slugify(e.target.value)); }}
            className="block w-full resize-none bg-transparent text-3xl font-bold tracking-tight text-fg placeholder:text-slate-400 focus:outline-none sm:text-4xl [field-sizing:content]" />
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-500">
            <span>Permalink:</span>
            <span className="break-all font-mono text-xs">jithendar.com/{v.collection}/</span>
            <label htmlFor="slug-inline" className="sr-only">URL slug</label>
            <input id="slug-inline" value={v.slug} onChange={(e) => { setSlugTouched(true); set("slug", slugify(e.target.value)); }}
              className="min-w-0 flex-1 rounded-md border border-line bg-surface px-2 py-1 font-mono text-xs" />
            {!SLUG.test(v.slug) ? <span className="text-red-600">lowercase letters, numbers and hyphens</span> : slugAvailable === false ? <span className="text-red-600">already used</span> : null}
            {isLive && committed.slug !== v.slug && <span className="text-warning">The old URL will redirect here.</span>}
          </div>
          {!wide && checks}

          <BlockEditor key={editorKey} value={v.body} onChange={(md) => set("body", md)} mediaContext={context} generate={{ ...imageGeneration, postId: id, title: v.title, summary: v.description }} />
        </div>

        {/* Below xl the settings follow the body in the page (an overlay until D-332), in four groups instead of eleven boxes. */}
        <aside id="post-settings" aria-label="Post settings"
          className={`${focus ? "hidden" : ""} space-y-3 xl:sticky xl:top-[calc(var(--spacing-chrome)+2rem)] xl:max-h-[calc(100dvh-var(--spacing-chrome)-3rem)] xl:self-start xl:overflow-y-auto`}>
          <h2 className="pt-2 text-lg font-semibold text-fg xl:sr-only">Post settings</h2>
          {wide && checks}

          <Panel title="Publishing" open>
            <PanelPart title="Status & publishing">
              <p className="text-sm">Status: <strong className="capitalize">{committed.status}</strong>{isScheduled && committed.publishedAt ? <> for <LocalTime iso={committed.publishedAt} /></> : ""}</p>
              <Field label="Publish date & time (India Standard Time)" htmlFor="publishedAt" hint="Leave empty to publish now. A future time schedules the post; the server publishes it at that time.">
                <Input id="publishedAt" type="datetime-local" value={isoToIstInput(v.publishedAt)} onChange={(e) => set("publishedAt", istInputToIso(e.target.value))} />
              </Field>
              {!isLive && (
                <Field label="Workflow" htmlFor="status">
                  <Select id="status" value={v.status === "review" ? "review" : "draft"} onChange={(e) => set("status", e.target.value as PostFormValue["status"])}>
                    <option value="draft">Draft</option>
                    <option value="review">Ready for review</option>
                  </Select>
                </Field>
              )}
              {isLive && (
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-0.5" checked={substantive} onChange={(e) => setSubstantive(e.target.checked)} />
                  <span>Substantive update (shows “Updated” with the current time — do not use for typo fixes)</span>
                </label>
              )}
              {v.updatedAt && <p className="text-xs text-slate-500">Last substantive update: <LocalTime iso={v.updatedAt} /></p>}
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5" checked={v.pinned} disabled={!canPin} onChange={(e) => { const on = e.target.checked; setV((p) => ({ ...p, pinned: on, pinnedUntil: on ? p.pinnedUntil : null })); }} />
                <span>Pin to the top: listed first on the homepage and on its section and topic pages, most recently pinned first. Feeds and sitemaps keep date order.{canPin ? "" : " Only admins can pin or unpin."}</span>
              </label>
              {v.pinned && (
                <Field label="Pinned until (India Standard Time)" optional htmlFor="pinnedUntil" hint="Leave empty to keep it pinned until you unpin it. After this time it is listed by date again.">
                  <Input id="pinnedUntil" type="datetime-local" disabled={!canPin} value={isoToIstInput(v.pinnedUntil)} onChange={(e) => set("pinnedUntil", istInputToIso(e.target.value))} />
                </Field>
              )}
              {v.pinned && v.pinnedUntil && v.pinnedUntil === committed.pinnedUntil && Date.parse(v.pinnedUntil) <= openedAt && (
                <p className="text-xs text-slate-500">The pin ended on <LocalTime iso={v.pinnedUntil} />: the post is listed by date again.{canPin ? " Set a later end or clear it to pin it again, or unpin it." : ""}</p>
              )}
              {(isLive || isScheduled) && <Button type="button" variant="ghost" onClick={() => window.confirm("Switch to draft? The post is removed from the site.") && commit("unpublish")}>Switch to draft</Button>}
              {isLive && <Link href={publicPath} target="_blank" className="block text-sm font-semibold underline">View post ↗</Link>}
              <p className="text-xs text-slate-500">Author: {authorName}</p>
            </PanelPart>
            <PanelPart title="Excerpt">
              <Field label="Summary" htmlFor="description" hint={`${summaryCount(v.description)}. Shown on cards, in feeds and as the default search snippet.`}>
                <Textarea id="description" rows={3} maxLength={DESCRIPTION_LENGTH.max} value={v.description} onChange={(e) => set("description", e.target.value)} />
              </Field>
            </PanelPart>
            <PanelPart title="Categories & tags">
              <Field label="Section" htmlFor="collection">
                <Select id="collection" value={v.collection} onChange={(e) => {
                  const c = e.target.value as PostFormValue["collection"];
                  setV((p) => ({ ...p, collection: c, contentType: TYPES[c].some((t) => t.value === p.contentType) ? p.contentType : TYPES[c][0]!.value }));
                }}>
                  <option value="blog">Articles</option>
                  <option value="news">News</option>
                  <option value="projects">Projects</option>
                </Select>
              </Field>
              <Field label="Type" htmlFor="contentType">
                <Select id="contentType" value={v.contentType} onChange={(e) => set("contentType", e.target.value)}>
                  {TYPES[v.collection].map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                </Select>
              </Field>
              <Field label="Category" htmlFor="category">
                <Select id="category" value={v.category} onChange={(e) => set("category", e.target.value)}>
                  {categories.map((c) => <option key={c.slug} value={c.slug}>{c.label}</option>)}
                </Select>
              </Field>
              <Field label="Tags" htmlFor="tags" hint="Comma separated. Use a few precise tags.">
                <Input id="tags" value={v.tags.join(", ")} onChange={(e) => set("tags", e.target.value.split(",").map((t) => t.trim()).filter(Boolean))} />
              </Field>
            </PanelPart>
            <PanelPart title="Access">
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5" checked={v.membersOnly} onChange={(e) => set("membersOnly", e.target.checked)} />
                <span>Members only: readers must sign in or create an account to read the whole article</span>
              </label>
              {v.membersOnly && (
                <Field label="Public preview (%)" optional htmlFor="previewPercent" hint="How much of this article signed-out readers can read (5–95). Empty uses the site default from Admin → Users → Members-only articles. The cut falls between paragraphs.">
                  <Input
                    id="previewPercent"
                    type="number"
                    min={5}
                    max={95}
                    step={1}
                    inputMode="numeric"
                    placeholder="Site default"
                    value={v.previewPercent ?? ""}
                    onChange={(e) => {
                      const n = Math.round(Number(e.target.value));
                      set("previewPercent", e.target.value.trim() === "" || !Number.isFinite(n) ? null : n);
                    }}
                  />
                </Field>
              )}
            </PanelPart>
          </Panel>

          <Panel title="SEO" open>
            <PanelPart title="Search appearance">
              <SearchPreview url={`jithendar.com${publicPath}`} title={v.seoTitle || v.title} description={v.seoDescription || v.description} />
              <Field label="SEO title (optional)" htmlFor="seoTitle" hint={`${seoTitleCount(v.seoTitle)}. Defaults to the post title.`}>
                <Input id="seoTitle" value={v.seoTitle ?? ""} maxLength={SEO_TITLE_MAX} onChange={(e) => set("seoTitle", e.target.value || null)} />
              </Field>
              <SeoSuggest field="seoTitle" kind="post" id={id} title={v.title} summary={v.description} body={v.body} current={v.seoTitle} onPick={(t) => set("seoTitle", t)} />
              <Field label="Meta description" optional htmlFor="seoDescription" hint={`${metaDescriptionCount(v.seoDescription)}. Shown in search results; defaults to the summary.`}>
                <Textarea id="seoDescription" rows={3} maxLength={DESCRIPTION_LENGTH.max} value={v.seoDescription ?? ""} onChange={(e) => set("seoDescription", e.target.value || null)} />
              </Field>
              <SeoSuggest field="seoDescription" kind="post" id={id} title={v.title} summary={v.description} body={v.body} current={v.seoDescription} onPick={(t) => set("seoDescription", t)} />
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5" checked={v.noindex} onChange={(e) => set("noindex", e.target.checked)} />
                <span>Hide from search engines (noindex; left out of sitemaps)</span>
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5" checked={v.cornerstone === true} onChange={(e) => set("cornerstone", e.target.checked)} />
                <span>Cornerstone article: one of the site&apos;s key articles. Internal linking prefers it as a target, and you are reminded when it has not had a substantive update for a while. Readers do not see this.</span>
              </label>
              <Field label="Canonical URL override" htmlFor="canonical" hint="Only when this post was first published elsewhere and should credit that URL. Leave empty otherwise.">
                <Input id="canonical" type="url" value={v.canonicalUrl ?? ""} onChange={(e) => set("canonicalUrl", e.target.value || null)} placeholder="https://…" />
              </Field>
              <CustomJsonLdField value={v.customJsonLd ?? null} onChange={(x) => set("customJsonLd", x)} path={publicPath} canonical={v.canonicalUrl} />
            </PanelPart>
            <PanelPart title="SEO & readability">
              <SeoAnalysisPanel analysis={analysis} keyphrase={v.focusKeyphrase} onKeyphraseChange={(k) => set("focusKeyphrase", k)} />
            </PanelPart>
            {id && (
              <PanelPart title="Link suggestions">
                <LinkSuggestions postId={id} body={v.body} onApply={(next) => { set("body", next); setEditorKey((k) => k + 1); }} />
            </PanelPart>
            )}
          </Panel>

          <Panel title="Media" open>
            <PanelPart title="Featured image">
              <CoverImagePicker value={v.featuredImage} onChange={(img) => set("featuredImage", img)} context={context} generate={{ ...imageGeneration, postId: id, title: v.title, summary: v.description, topics: [categories.find((c) => c.slug === v.category)?.label ?? "", ...v.tags.slice(0, 3)], sections: sectionHeadings(v.body), body: v.body }} />
            </PanelPart>
            <PanelPart title="Social sharing">
              <SocialPreview title={v.socialTitle || v.seoTitle || v.title} description={v.socialDescription || v.seoDescription || v.description} image={(v.socialImage ?? v.featuredImage)?.src} />
              <Field label="Social title (optional)" htmlFor="socialTitle"><Input id="socialTitle" value={v.socialTitle ?? ""} maxLength={110} onChange={(e) => set("socialTitle", e.target.value || null)} /></Field>
              <Field label="Social description (optional)" htmlFor="socialDescription"><Textarea id="socialDescription" rows={2} maxLength={200} value={v.socialDescription ?? ""} onChange={(e) => set("socialDescription", e.target.value || null)} /></Field>
              <CoverImagePicker label="Social image (optional; defaults to the featured image)" value={v.socialImage} onChange={(img) => set("socialImage", img)} context={context} />
            </PanelPart>
          </Panel>

          <Panel title="Advanced">
            <PanelPart title="Sources, related & sponsorship">
              <Field label="Sources" htmlFor="sources" hint="One per line: Title | https://url | Publisher (the publisher can be left out). Required for News and Curated summaries.">
                <Textarea id="sources" rows={4} value={sources} onChange={(e) => setSources(e.target.value)} className="font-mono text-xs" />
              </Field>
              <Field label="Related posts" htmlFor="related" hint="One per line, e.g. blog/github-actions-authenticate-minikube">
                <Textarea id="related" rows={2} value={v.related.join("\n")} className="font-mono text-xs" onChange={(e) => set("related", e.target.value.split("\n").map((s) => s.trim()).filter(Boolean))} />
              </Field>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.sponsored} onChange={(e) => set("sponsored", e.target.checked)} /> Sponsored content</label>
              {v.sponsored && <Field label="Sponsor" htmlFor="sponsor"><Input id="sponsor" value={v.sponsor ?? ""} onChange={(e) => set("sponsor", e.target.value)} /></Field>}
            </PanelPart>
            {id && (
              <PanelPart title="Revisions">
                <RevisionsPanel
                  list={() => listPostRevisionsAction(id)}
                  load={async (revId) => {
                    if (dirty && !window.confirm("Load this revision into the editor? Your current unsaved changes are replaced (they stay in the autosave copy).")) return;
                    // The pin is placement, not content (D-128): loading an older revision keeps the current one.
                    load({ ...(await loadPostRevisionAction(id, revId)), pinned: v.pinned, pinnedUntil: v.pinnedUntil });
                    setState({ kind: "saved", message: "Revision loaded. Save to make it the current version; history is kept." });
                  }}
                  preview={async (revId) => loadPostRevisionAction(id, revId)}
                  kind="post"
                />
            </PanelPart>
            )}
          </Panel>

          {id && (
            <div className="pt-2">
            <Button type="button" variant="danger" onClick={trash} className="w-full">Move to trash</Button>
            </div>
          )}
        </aside>
      </div>

      <PreviewDialog open={preview} onClose={() => setPreview(false)} kind="post" payload={current} />
      <PublishChecklistDialog open={prepublish} onClose={() => setPrepublish(false)} source={analysisSource} scheduleAt={futureDate ? v.publishedAt : null}
        onConfirm={() => { setPrepublish(false); void commit("publish"); }} />
    </div>
  );
}
