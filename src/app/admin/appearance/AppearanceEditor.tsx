"use client";

import { formatLocal } from "@/components/LocalTime";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Dialog } from "@/components/admin/Dialog";
import { SettingsSections, useSettingsSection } from "@/components/admin/SettingsSections";
import { AlertIcon, CheckIcon, ExternalIcon } from "@/components/icons";
import { Alert, Button, inputClass, Spinner } from "@/components/ui/form";
import type { MenuIconName } from "@/lib/admin-menu";
import { defaultConfig, validateConfig, type SiteConfig } from "@/lib/site-config/schema";
import type { TemplateSample, TemplateType } from "@/lib/seo/title-templates";
import { summarizeChangesClient } from "./diff";
import { discardDraftAction, publishAction, saveDraftAction, type Conflict } from "./actions";
import { EditorContext, setIn } from "./fields";
import { HistoryPanel, TransferPanel } from "./history";
import { HomepagePanel } from "./homepage";
import { NavigationPanel } from "./menus";
import { AdvancedPanel, BlogPanel, BrandingPanel, FooterPanel, GeneralPanel, HeaderPanel, HireMePanel, MediaPanel, SeoPanel, ThemePanel } from "./panels";

export type EditorContext = {
  categories: { slug: string; label: string }[];
  authors: { slug: string; name: string }[];
  pages: { path: string; title: string }[];
  samplePaths: { path: string; label: string }[];
  /** One real page per title template type, for the previews in SEO & integrations. */
  titleSamples: Record<TemplateType, TemplateSample>;
  published: SiteConfig;
  publishedVersion: number;
  publishedAt: string | null;
  status: {
    storage: boolean;
    mail: boolean;
    turnstile: boolean;
    images: boolean;
    oauth: string[];
    googleVerification: number;
    bingVerification: number;
    ga4: boolean;
    ga4Active: boolean;
    adsense: { slots: number; test: boolean } | null;
    adsTxt: boolean;
    consentDefault: string;
    indexNow: boolean;
  };
};

const SECTIONS: readonly {
  id:
    | "general"
    | "branding"
    | "header"
    | "navigation"
    | "footer"
    | "theme"
    | "homepage"
    | "blog"
    | "media"
    | "seo"
    | "hireMe"
    | "advanced"
    | "history";
  label: string;
  description: string;
  group: string;
  groupIcon: MenuIconName;
  prefix: readonly string[];
  keywords?: readonly string[];
}[] = [
  { id: "general", label: "General", description: "Site identity, comments, registration, and maintenance mode.", group: "Site identity", groupIcon: "settings", prefix: ["general"], keywords: ["site", "title", "maintenance", "comments"] },
  { id: "branding", label: "Branding", description: "Logos, favicon, Apple touch icon, and social sharing image.", group: "Site identity", groupIcon: "settings", prefix: ["branding"], keywords: ["logo", "favicon", "brand"] },
  { id: "theme", label: "Typography & colours", description: "Font families, accent colours, dark mode, and control styling.", group: "Design", groupIcon: "appearance", prefix: ["theme"], keywords: ["fonts", "colors", "dark mode", "palette"] },
  { id: "header", label: "Header", description: "Header layout, search toggle, and announcement bar.", group: "Layout & navigation", groupIcon: "pages", prefix: ["header"], keywords: ["announcement", "banner", "top bar"] },
  { id: "navigation", label: "Navigation", description: "Primary navigation links, footer menus, and social links.", group: "Layout & navigation", groupIcon: "pages", prefix: ["navigation"], keywords: ["menus", "links", "social"] },
  { id: "footer", label: "Footer", description: "Footer bio, copyright notice, RSS, and legal links.", group: "Layout & navigation", groupIcon: "pages", prefix: ["footer"], keywords: ["copyright", "bottom"] },
  { id: "homepage", label: "Homepage", description: "Hero block, featured articles, topics strip, and sections.", group: "Layout & navigation", groupIcon: "pages", prefix: ["homepage"], keywords: ["hero", "landing", "home"] },
  { id: "blog", label: "Blog & articles", description: "Article reading defaults, listings, and table of contents.", group: "Content & SEO", groupIcon: "posts", prefix: ["blog"], keywords: ["posts", "reading", "toc"] },
  { id: "media", label: "Media", description: "Image corner radius, caption alignment, and gallery columns.", group: "Content & SEO", groupIcon: "posts", prefix: ["media"], keywords: ["images", "gallery", "captions"] },
  { id: "seo", label: "SEO & integrations", description: "Title format, structured data, and integration status.", group: "Content & SEO", groupIcon: "posts", prefix: ["seo"], keywords: ["metadata", "json-ld", "robots"] },
  { id: "hireMe", label: "Hire me", description: "Services, availability, consultation pricing, and Cal.com toggle.", group: "Content & SEO", groupIcon: "posts", prefix: ["hireMe"], keywords: ["consulting", "booking", "services"] },
  { id: "advanced", label: "Advanced", description: "Custom sitewide CSS and advanced overrides.", group: "Advanced", groupIcon: "tools", prefix: ["advanced"], keywords: ["css", "custom"] },
  { id: "history", label: "Revision history", description: "Restore earlier versions, import/export JSON, or reset defaults.", group: "Advanced", groupIcon: "tools", prefix: [], keywords: ["versions", "rollback", "import", "export", "reset"] },
];
type SectionId = (typeof SECTIONS)[number]["id"];

type SaveState = "saved" | "pending" | "saving" | "error" | "conflict";

const DEVICES = [
  { id: "phone", label: "Phone", width: 390 },
  { id: "tablet", label: "Tablet", width: 768 },
  { id: "desktop", label: "Desktop", width: 1280 },
] as const;

export function AppearanceEditor({
  initial,
  context,
  initialSection,
}: {
  initial: { config: unknown; version: number; baseVersion: number; updatedAt: string | null };
  context: EditorContext;
  initialSection?: string;
}) {
  // The admin menu links straight to sections of this page (Menus, Homepage, Typography & colours, General). The
  // shared hook keeps the open section and `?section=` in step both ways (components/admin/SettingsSections.tsx).
  const [section, setSection] = useSettingsSection<SectionId>(SECTIONS, initialSection, "general");
  const [draft, setDraft] = useState<unknown>(initial.config);
  const [state, setState] = useState<SaveState>("saved");
  const [message, setMessage] = useState<{ tone: "success" | "error" | "info"; text: string; list?: string[] } | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [published, setPublished] = useState({ config: context.published, version: context.publishedVersion });

  const draftRef = useRef(draft);
  const versionRef = useRef(initial.version);
  const savedJson = useRef(JSON.stringify(initial.config));
  const timer = useRef<number | undefined>(undefined);
  const inflight = useRef<Promise<number> | null>(null);

  const check = useMemo(() => validateConfig(draft), [draft]);
  const issues = useMemo(() => (check.ok ? [] : check.issues), [check]);
  const changes = useMemo(() => summarizeChangesClient(published.config, check.ok ? check.config : draft), [published.config, draft, check]);

  /** Save now if anything changed; resolves to the current draft version. */
  const save = useCallback(async (): Promise<number> => {
    if (inflight.current) await inflight.current;
    const json = JSON.stringify(draftRef.current);
    if (json === savedJson.current) {
      setState((s) => (s === "pending" ? "saved" : s));
      return versionRef.current;
    }
    setState("saving");
    const run = (async () => {
      const r = await saveDraftAction(draftRef.current, versionRef.current);
      if (r.ok) {
        versionRef.current = r.version;
        savedJson.current = json;
        setState(JSON.stringify(draftRef.current) === json ? "saved" : "pending");
      } else if (r.conflict) {
        setConflict(r.conflict);
        setState("conflict");
      } else {
        setState("error");
        setMessage({ tone: "error", text: r.error });
      }
      return versionRef.current;
    })();
    inflight.current = run;
    try {
      return await run;
    } finally {
      inflight.current = null;
    }
  }, []);

  const flush = useCallback(async () => {
    window.clearTimeout(timer.current);
    return save();
  }, [save]);

  const update = useCallback(
    (next: unknown) => {
      draftRef.current = next;
      setDraft(next);
      setState("pending");
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void save(), 1000);
    },
    [save],
  );

  const set = useCallback((path: string, value: unknown) => update(setIn(draftRef.current, path, value)), [update]);

  /** Replace the draft with a server-provided one (restore, discard, conflict resolution). */
  const replace = useCallback((config: unknown, version: number) => {
    window.clearTimeout(timer.current);
    draftRef.current = config;
    versionRef.current = version;
    savedJson.current = JSON.stringify(config);
    setDraft(config);
    setState("saved");
  }, []);

  // Warn before leaving with unsaved edits.
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (state === "pending" || state === "saving") e.preventDefault();
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [state]);

  const sectionIssues = (id: SectionId) => issues.filter((i) => SECTIONS.find((s) => s.id === id)!.prefix.some((p) => i.path === p || i.path.startsWith(`${p}.`))).length;
  const api = useMemo(() => ({ draft, set, issues }), [draft, set, issues]);
  const current = SECTIONS.find((s) => s.id === section)!;

  async function publish(note: string) {
    const version = await flush();
    const r = await publishAction(version, note);
    if (r.ok) {
      setPublished({ config: draftRef.current as SiteConfig, version: r.version });
      // Publishing bumps the draft version server-side (the draft is rebased on what went live).
      versionRef.current = version + 1;
      setPublishOpen(false);
      setMessage({ tone: "success", text: `Published as version ${r.version}. The site is updated on every server.` });
    } else if (r.conflict) {
      setPublishOpen(false);
      setConflict(r.conflict);
      setState("conflict");
    } else {
      setMessage({ tone: "error", text: r.error, list: r.issues });
    }
  }

  async function discard() {
    if (!window.confirm("Discard all unpublished changes? The draft returns to what is live.")) return;
    window.clearTimeout(timer.current);
    const r = await discardDraftAction();
    if (r.ok) {
      replace(r.config, r.version);
      setMessage({ tone: "info", text: "Draft discarded. It now matches the live site." });
    } else setMessage({ tone: "error", text: r.error });
  }

  return (
    <EditorContext.Provider value={api}>
      <div className="space-y-6">
        <h1 className="text-xl font-semibold tracking-tight text-fg">Appearance</h1>
        {/* One bar (D-335): the section being edited, the draft's state and its actions, sticky under the admin chrome
            (and under the Menu bar on a phone) at every width. Before, a phone had this bar fixed at the bottom and the
            section's own sticky header at the top, which together covered about 200px of the fields. */}
        <div data-save-bar className="sticky top-[calc(var(--spacing-chrome)+var(--admin-menu-bar,0px))] z-20 -mx-4 border-b border-line bg-canvas/95 px-4 py-2 shadow-xs backdrop-blur-md sm:mx-0 sm:rounded-xl sm:border sm:py-3">
          <div className="flex items-center gap-2 sm:gap-3">
            <div className="min-w-0 flex-1">
              <p className="flex min-w-0 items-center gap-2 text-sm font-semibold text-fg">
                <span className="truncate">{current.label}</span>
                {sectionIssues(current.id) > 0 && (
                  <span className="shrink-0 rounded-full bg-danger-muted px-1.5 py-0.5 text-xs font-semibold text-danger-strong">
                    {sectionIssues(current.id)}
                    <span className="sr-only"> problems</span>
                  </span>
                )}
              </p>
              <SaveStatus state={state} issues={issues.length} changes={changes.length} />
            </div>
            <div className="flex shrink-0 flex-wrap justify-end gap-1.5 sm:gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={discard} disabled={changes.length === 0 && state === "saved"} aria-label="Discard draft">
                <span className="sm:hidden">Discard</span>
                <span className="max-sm:hidden">Discard draft</span>
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={async () => {
                  await flush();
                  setPreviewOpen(true);
                }}
              >
                Preview
              </Button>
              <Button type="button" size="sm" onClick={() => setPublishOpen(true)} disabled={state === "conflict"}>
                Publish
              </Button>
            </div>
          </div>
        </div>

        {conflict && (
          <Alert>
            Another administrator saved the draft{conflict.updatedAt ? ` at ${formatLocal(new Date(conflict.updatedAt).toISOString(), "time")}` : ""} while you were editing.
            <div className="mt-2 flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="secondary" onClick={() => (replace(conflict.config, conflict.version), setConflict(null))}>
                Load their version
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  versionRef.current = conflict.version;
                  savedJson.current = "";
                  setConflict(null);
                  void save();
                }}
              >
                Keep mine (overwrite)
              </Button>
            </div>
          </Alert>
        )}
        {message && (
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <Alert tone={message.tone}>
                {message.text}
                {message.list && (
                  <ul className="mt-1 list-disc pl-5">
                    {message.list.map((l) => (
                      <li key={l}>{l}</li>
                    ))}
                  </ul>
                )}
              </Alert>
            </div>
            <Button type="button" size="sm" variant="ghost" onClick={() => setMessage(null)}>
              Dismiss
            </Button>
          </div>
        )}

        <SettingsSections
          sections={SECTIONS.map((s) => ({
            id: s.id,
            label: s.label,
            description: s.description,
            group: s.group,
            groupIcon: s.groupIcon,
            keywords: s.keywords,
            problems: sectionIssues(s.id),
          }))}
          current={section}
          onSelect={(id) => setSection(id as SectionId)}
          stickyHeader={false}
          hasStickyToolbar
        >
            <h2 className="sr-only">{current.label}</h2>
            {section === "general" && <GeneralPanel />}
            {section === "branding" && <BrandingPanel />}
            {section === "header" && <HeaderPanel ctx={context} />}
            {section === "navigation" && <NavigationPanel ctx={context} />}
            {section === "footer" && <FooterPanel />}
            {section === "theme" && <ThemePanel />}
            {section === "homepage" && <HomepagePanel ctx={context} />}
            {section === "blog" && <BlogPanel />}
            {section === "media" && <MediaPanel ctx={context} />}
            {section === "seo" && <SeoPanel ctx={context} />}
            {section === "hireMe" && <HireMePanel />}
            {section === "advanced" && <AdvancedPanel />}
            {section === "history" && (
              <>
                <HistoryPanel
                  flush={flush}
                  onLoaded={(config, version, text) => {
                    replace(config, version);
                    setMessage({ tone: "success", text });
                  }}
                />
                <TransferPanel
                  onImport={(config, text) => {
                    update(config);
                    setMessage({ tone: "info", text });
                  }}
                  onReset={() => {
                    update(defaultConfig());
                    setMessage({ tone: "info", text: "Every setting in the draft is back to its default. Publish to apply." });
                  }}
                />
              </>
            )}
        </SettingsSections>
      </div>

      <PreviewDialog open={previewOpen} onClose={() => setPreviewOpen(false)} paths={context.samplePaths} />
      <PublishDialog open={publishOpen} onClose={() => setPublishOpen(false)} issues={issues} changes={changes} onPublish={publish} />
    </EditorContext.Provider>
  );
}

function SaveStatus({ state, issues, changes }: { state: SaveState; issues: number; changes: number }) {
  const text =
    state === "saving" ? "Saving draft…" : state === "pending" ? "Unsaved changes" : state === "error" ? "Draft not saved" : state === "conflict" ? "Edit conflict" : changes > 0 ? `Draft saved · ${changes} unpublished change${changes === 1 ? "" : "s"}` : "Draft matches the live site";
  return (
    <p role="status" aria-live="polite" className="mt-0.5 flex flex-wrap items-center gap-x-2 text-sm text-fg-subtle">
      {state === "saving" ? <Spinner className="h-3.5 w-3.5" /> : state === "error" || state === "conflict" ? <AlertIcon className="h-3.5 w-3.5 text-red-600" /> : <CheckIcon className="h-3.5 w-3.5" />}
      {text}
      {issues > 0 && <span className="text-danger">· {issues} to fix before publishing</span>}
    </p>
  );
}

/** The real site, rendered with the draft (admin-only preview cookie), at phone, tablet and desktop widths. */
function PreviewDialog({ open, onClose, paths }: { open: boolean; onClose: () => void; paths: { path: string; label: string }[] }) {
  const [device, setDevice] = useState<(typeof DEVICES)[number]["id"]>("desktop");
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    // On a phone the preview opens at phone width (D-335): a desktop-wide page there is a sideways scroll.
    if (open && typeof window !== "undefined" && window.matchMedia?.("(max-width: 639.98px)").matches) setDevice("phone");
  }
  const [path, setPath] = useState(paths[0]?.path ?? "/");
  const [nonce, setNonce] = useState(0);
  const width = DEVICES.find((d) => d.id === device)!.width;
  const src = `/api/admin/appearance/preview?path=${encodeURIComponent(path)}&n=${nonce}`;
  const close = () => {
    // End the preview session so other tabs show the live site again.
    void fetch("/api/admin/appearance/preview?exit=1", { redirect: "manual", cache: "no-store" });
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title="Preview the draft"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="group" aria-label="Device width" className="flex gap-1">
            {DEVICES.map((d) => (
              <Button key={d.id} type="button" size="sm" variant={device === d.id ? "primary" : "secondary"} aria-pressed={device === d.id} onClick={() => setDevice(d.id)}>
                {d.label}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setNonce((n) => n + 1)}>
              Reload
            </Button>
            <a href={src} target="_blank" rel="noopener" className="inline-flex items-center gap-1 text-sm font-semibold text-accent-text hover:underline">
              Open in a new tab <ExternalIcon className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>
      }
    >
      <label className="mb-3 block max-w-sm text-sm">
        <span className="mb-1 block font-medium text-fg">Page</span>
        <select value={path} onChange={(e) => setPath(e.target.value)} className={inputClass}>
          {paths.map((p) => (
            <option key={p.path} value={p.path}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      <p className="mb-3 text-sm text-fg-subtle">Only you can see this preview; it is never cached or indexed. Links inside the preview keep showing the draft until you close it.</p>
      {open && (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface-sunken p-2">
          <iframe key={src} title={`Draft preview at ${width}px`} src={src} style={{ width: device === "phone" ? `min(${width}px, 100%)` : width }} className="mx-auto block h-[65dvh] max-w-none rounded-lg border-0 bg-white" />
        </div>
      )}
    </Dialog>
  );
}

function PublishDialog({ open, onClose, issues, changes, onPublish }: { open: boolean; onClose: () => void; issues: { path: string; message: string }[]; changes: string[]; onPublish: (note: string) => Promise<void> }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Publish changes"
      size="md"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            loading={busy}
            disabled={issues.length > 0 || changes.length === 0}
            onClick={async () => {
              setBusy(true);
              await onPublish(note);
              setBusy(false);
              setNote("");
            }}
          >
            Publish now
          </Button>
        </div>
      }
    >
      {issues.length > 0 ? (
        <Alert>
          Fix these first:
          <ul className="mt-1 list-disc pl-5">
            {issues.slice(0, 12).map((i) => (
              <li key={i.path + i.message}>
                <span className="font-mono text-xs">{i.path}</span>: {i.message}
              </li>
            ))}
          </ul>
        </Alert>
      ) : changes.length === 0 ? (
        <p className="text-sm text-fg-muted">The draft matches the live site. There is nothing to publish.</p>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-fg-muted">These areas will change for every reader as soon as you publish. You can restore the current version later from Revision history.</p>
          <ul className="max-h-48 list-disc overflow-y-auto pl-5 text-sm text-fg">
            {changes.map((c) => (
              <li key={c} className="font-mono text-xs">
                {c}
              </li>
            ))}
          </ul>
          <label className="block space-y-1.5 text-sm">
            <span className="block font-medium text-fg">Note for the history (optional)</span>
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} className={inputClass} placeholder="e.g. New header and footer" />
          </label>
        </div>
      )}
    </Dialog>
  );
}
