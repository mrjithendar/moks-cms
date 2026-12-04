"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, type MouseEvent, type ReactNode } from "react";
import { MenuGlyph } from "@/components/admin/menu-icons";
import { settingsNavClass, settingsNavItemClass, UnsavedChangesBoundary, useMayLeave } from "@/components/admin/SettingsSections";
import { inputClass } from "@/components/ui/form";
import type { MenuIconName } from "@/lib/admin-menu";

export type NavPart = { id: string; label: string };
export type NavGroup = { id: string; label: string; icon: MenuIconName; part: string; href: string };
export type NavSection = { id: string; label: string; anchor: string };

/**
 * Editorial calendar → Settings: the vertical navigation beside the open group (lib/content-settings.ts lists the
 * groups), and the group's content (D-166).
 *
 * - From `lg` up: a sticky, independently scrolling list of the groups under their headings; the open group lists its
 *   sections underneath, as links to where each is drawn on the page.
 * - Below `lg` (phones and portrait tablets): one `<select>` of the groups, by heading. Nothing scrolls sideways.
 * - The forms inside report unsaved changes (`useUnsavedChanges`, as in the Settings area): leaving the group then
 *   asks first, and so does closing the tab.
 */
export function ContentSettingsLayout({ parts, groups, current, sections, section, children }: { parts: readonly NavPart[]; groups: readonly NavGroup[]; current: string; sections: readonly NavSection[]; section?: string; children: ReactNode }) {
  return (
    <UnsavedChangesBoundary current={`${current}:${section ?? ""}`}>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[13rem_minmax(0,1fr)] lg:items-start lg:gap-8 xl:grid-cols-[15.5rem_minmax(0,1fr)]">
        <ContentSettingsNav parts={parts} groups={groups} current={current} sections={sections} section={section} />
        <div className="min-w-0">{children}</div>
      </div>
    </UnsavedChangesBoundary>
  );
}

function ContentSettingsNav({ parts, groups, current, sections, section }: { parts: readonly NavPart[]; groups: readonly NavGroup[]; current: string; sections: readonly NavSection[]; section?: string }) {
  const router = useRouter();
  const mayLeave = useMayLeave();
  const guard = (open: boolean) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (!open && !mayLeave()) e.preventDefault();
  };
  const choose = (id: string) => {
    const g = groups.find((x) => x.id === id);
    if (!g || id === current || !mayLeave()) return;
    router.push(g.href);
  };
  const of = (part: string) => groups.filter((g) => g.part === part);

  return (
    <nav aria-label="Content settings" className={settingsNavClass}>
      {/* Phones and portrait tablets: one select. */}
      <label className="block rounded-xl border border-line bg-surface p-3 shadow-xs lg:hidden">
        <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-fg-subtle">Content settings</span>
        <select value={current} onChange={(e) => choose(e.target.value)} className={inputClass}>
          {parts.map((p) => (
            <optgroup key={p.id} label={p.label}>
              {of(p.id).map((g) => (
                <option key={g.id} value={g.id}>
                  {g.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>

      {/* Desktop and landscape tablets: the list. */}
      <div className="hidden rounded-xl border border-line bg-surface p-2 shadow-xs lg:block">
        {parts.map((p, i) => (
          <div key={p.id} className={i > 0 ? "mt-2 border-t border-line pt-2" : undefined}>
            <p className="px-3 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">{p.label}</p>
            <ul className="space-y-0.5">
              {of(p.id).map((g) => {
                const open = g.id === current;
                return (
                  <li key={g.id}>
                    <Link href={g.href} aria-current={open ? "page" : undefined} onClick={guard(open)} className={settingsNavItemClass(open)}>
                      <span className="flex min-w-0 items-center gap-2.5">
                        <MenuGlyph name={g.icon} className="h-4 w-4 shrink-0 opacity-80" />
                        <span className="min-w-0 leading-5 [overflow-wrap:anywhere]">{g.label}</span>
                      </span>
                    </Link>
                    {open && sections.length > 1 && (
                      <ul aria-label={`${g.label} sections`} className="mb-1.5 ml-5 mt-0.5 space-y-0.5 border-l border-line pl-2">
                        {sections.map((s) => (
                          <li key={s.id}>
                            <a
                              href={`#${s.anchor}`}
                              aria-current={s.id === section ? "location" : undefined}
                              className={`block rounded-md px-2 py-1 text-[0.8125rem] leading-5 transition-colors [overflow-wrap:anywhere] hover:bg-surface-sunken hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${s.id === section ? "font-medium text-fg" : "text-fg-muted"}`}
                            >
                              {s.label}
                            </a>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </nav>
  );
}

/**
 * Brings the section an address names (`?section=<id>`, which every settings link and form redirect uses) into view
 * once the page is drawn. A `#field` in the address wins (UnsavedChangesBoundary puts the cursor there).
 */
export function ScrollToSection({ anchor }: { anchor: string | null }) {
  useEffect(() => {
    if (!anchor || window.location.hash) return;
    const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.getElementById(anchor)?.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
  }, [anchor]);
  return null;
}
