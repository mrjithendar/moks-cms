import Link from "@/components/admin/AdminLink";
import type { ReactNode } from "react";
import { Flash } from "@/components/admin/Flash";
import { Card } from "@/components/admin/ui";
import { buttonClass } from "@/components/ui/form";
import { settingsHref, settingsSectionAnchor, type SettingsSectionDef } from "@/lib/settings-areas";
import { SECTION_RENDERS } from "./sections";

/**
 * How a settings workspace draws a group: all of its sections one after the other, each loading its own data and
 * saving on its own (app/admin/settings/sections). Shared by Editorial → Settings (D-166) and Admin settings
 * (D-169), so a section looks the same in both and a saved form's message lands in the section it came from.
 */

/** The sections that have something to do now (SectionImpl.available), in their order. */
export async function listedSections(sections: readonly SettingsSectionDef[]): Promise<SettingsSectionDef[]> {
  const ok = await Promise.all(sections.map((s) => SECTION_RENDERS[s.id]?.available?.().catch(() => true) ?? true));
  return sections.filter((_, i) => ok[i]);
}

/**
 * Every section of a group, drawn: each gets the page's heading unless its render draws its own or it is the group's
 * only section (`single`: the group's heading stands for it); `?ok=` / `?error=` show in the section the address names
 * (`flashIn`). `eyebrow` names the heading a section starts (AI & SEO's subgroups), above its first section.
 */
export async function StackedSections({ sections, query, flashIn, single, eyebrows = {} }: { sections: readonly SettingsSectionDef[]; query: Record<string, string | undefined>; flashIn: string | null; single: boolean; eyebrows?: Record<string, string> }) {
  // Each section loads its own data; they are drawn in the order of the registry.
  const panels = await Promise.all(sections.map((s) => SECTION_RENDERS[s.id]!.render(query)));
  return (
    <>
      {sections.map((s, i) => (
        <SectionBlock key={s.id} section={s} first={i === 0} heading={!single} eyebrow={eyebrows[s.id]} flash={s.id === flashIn ? <Flash ok={query.ok} error={query.error} /> : null}>
          {panels[i] ?? (
            <Card>
              <p className="text-sm text-fg-muted">Nothing to set here.</p>
            </Card>
          )}
        </SectionBlock>
      ))}
    </>
  );
}

/**
 * One section of the group: its heading (unless its render draws its own, or it is the group's only section), a saved
 * form's message, then its forms. A link to it lands just below the sticky header (the page's scroll-padding-top,
 * globals.css): the inline margin replaces the admin-wide anchor margin (`[data-admin-shell] …[id]`, which a utility
 * class cannot outrank), meant for a sticky section header these pages do not have.
 */
export function SectionBlock({ section, first, heading, eyebrow, flash, children }: { section: SettingsSectionDef; first: boolean; heading: boolean; eyebrow?: string; flash: ReactNode; children: ReactNode }) {
  const own = !heading || SECTION_RENDERS[section.id]?.ownHeading;
  return (
    <section id={settingsSectionAnchor(section.id)} aria-label={section.label} style={{ scrollMarginTop: "1rem" }} className={`space-y-4 ${first ? "" : "border-t border-line pt-8"}`}>
      {eyebrow && <p className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">{eyebrow}</p>}
      {!own && (
        <div className="min-w-0">
          <h3 className="text-lg font-semibold text-fg [overflow-wrap:anywhere]">{section.label}</h3>
          <p className="mt-1 max-w-3xl text-sm leading-6 text-fg-muted">{section.description}</p>
        </div>
      )}
      {flash}
      {children}
    </section>
  );
}

/**
 * A group whose sections (some or all) belong to the SEO agent while it is not set up: why, and how to set it up. `of`
 * names what is counted: the group, or one page of it (D-317: AI & SEO's pages of their own).
 */
export function AgentHiddenNotice({ shown, hidden, reason, of = "group" }: { shown: number; hidden: number; reason?: string; of?: "group" | "page" }) {
  return (
    <Card>
      <p className="text-sm text-fg-muted">
        {shown === 0 ? `Every setting of this ${of} belongs to the SEO agent, which is not set up.` : `${hidden} more setting${hidden === 1 ? "" : "s"} of this ${of} belong${hidden === 1 ? "s" : ""} to the SEO agent, which is not set up.`} {reason}
      </p>
      <Link href={settingsHref("seo-agent")} className={`${buttonClass("primary", "sm")} mt-3`}>
        Set up the SEO agent
      </Link>
    </Card>
  );
}
