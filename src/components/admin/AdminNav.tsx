"use client";

import Link from "@/components/admin/AdminLink";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown, CloseIcon, MenuIcon } from "@/components/icons";
import { arrangeMenu, currentOf, filterMenu, MAX_PINS, NAV_PREFS_COOKIE, subsShown, writeNavPrefs, type MenuEntry, type MenuIconName, type NavItem, type NavPrefs } from "@/lib/admin-menu";
import { MenuGlyph } from "./menu-icons";

export type { NavItem };

const ROW = "flex min-h-11 md:min-h-10 w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
const IDLE = "text-fg-muted hover:bg-surface-sunken hover:text-fg";
const ACTIVE = "bg-accent-soft font-semibold text-accent-text";

function Badge({ value = 0 }: { value?: number }) {
  if (!value) return null;
  return <span className="rounded-full bg-accent px-2 py-0.5 text-xs font-semibold text-on-accent">{value}<span className="sr-only"> pending</span></span>;
}

function savePrefs(prefs: NavPrefs) {
  try {
    document.cookie = `${NAV_PREFS_COOKIE}=${writeNavPrefs(prefs)}; path=/admin; max-age=31536000; samesite=lax${location.protocol === "https:" ? "; secure" : ""}`;
  } catch {
    // The choice still applies until this page is reloaded.
  }
}

/** The rows the arrow keys move between: every visible link and button of the menu's lists (not the pin buttons). */
function rowsOf(nav: HTMLElement): HTMLElement[] {
  return [...nav.querySelectorAll<HTMLElement>("[data-nav-row]")].filter((el) => el.getClientRects().length > 0 && !el.closest("[hidden]"));
}

/**
 * The admin sidebar (D-305): the five groups of lib/admin-menu.ts as an accordion (one group open at a time), each a list
 * of direct links. Above them, a filter and the pages a person pinned. An entry's sub-pages are drawn indented under it
 * (D-315 to D-320), and the button beside the entry opens and folds them (D-321, lib/admin-menu.ts subsShown); the
 * choice is kept in the cookie.
 */
export function AdminSidebar({ items, role, account, prefs }: { items: NavItem[]; role?: string; account?: ReactNode; prefs?: NavPrefs }) {
  const pathname = usePathname();
  const query = useSearchParams();
  const router = useRouter();
  const menu = arrangeMenu(items);
  const all = menu.groups.flatMap((group) => group.items);
  const current = currentOf(all, pathname, query);
  const groups = menu.groups;
  const activeGroup = groups.find((group) => group.items.some((item) => item === current))?.id;
  const address = `${pathname} ${current?.href ?? ""}`;
  const [previousAddress, setPreviousAddress] = useState(address);
  const [expanded, setExpanded] = useState<string | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [pins, setPins] = useState(prefs?.pins ?? []);
  const [subs, setSubs] = useState<Record<string, boolean>>(prefs?.subs ?? {});
  // The groups a person may open: a choice kept in the cookie that names none of them counts as none.
  const savedGroup = prefs?.group === null || groups.some((group) => group.id === prefs?.group) ? prefs?.group : undefined;
  const choices = useRef<NavPrefs>({ rail: prefs?.rail ?? false, pins: prefs?.pins ?? [], group: savedGroup, subs: prefs?.subs ?? {} });
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  // The group holding the current page, else the one the person left open (cookie), else none.
  const selectedGroup = expanded === undefined ? (activeGroup ?? savedGroup ?? null) : expanded;

  if (address !== previousAddress) {
    setPreviousAddress(address);
    setExpanded(undefined);
    setOpen(false);
    setSearch("");
  }

  useEffect(() => {
    if (open) closeButton.current?.focus();
  }, [open]);

  function closeMenu() {
    setOpen(false);
    menuButton.current?.focus();
  }

  function remember(patch: Partial<NavPrefs>) {
    choices.current = { ...choices.current, ...patch };
    savePrefs(choices.current);
  }

  function toggleGroup(id: string, open = selectedGroup !== id) {
    const next = open ? id : selectedGroup === id ? null : selectedGroup;
    setExpanded(next);
    remember({ group: next });
  }

  /** The entries that have sub-entries this person can see, and whether each shows them now. */
  const parents = new Set(all.map((item) => item.parent).filter((href): href is string => Boolean(href)));
  const shownSubs = (parent: string) => subsShown(parent, current?.href, current?.ancestors ?? current?.parent, subs);
  /** An entry is drawn while every entry it sits under shows its sub-entries (two levels at most, D-322). */
  const hiddenEntry = (item: MenuEntry) => (item.ancestors ?? (item.parent ? [item.parent] : [])).some((p) => !shownSubs(p));

  function toggleSubs(parent: string, show = !shownSubs(parent)) {
    // While one of its sub-pages is the current page an entry stays open: folding it would hide that page.
    if (!show && (current?.ancestors ?? (current?.parent ? [current.parent] : [])).includes(parent)) return;
    // The latest choice last, so the cookie keeps the newest ones when it trims (MAX_SUB_CHOICES).
    const next = { ...subs };
    delete next[parent];
    next[parent] = show;
    setSubs(next);
    remember({ subs: next });
  }

  function togglePin(href: string) {
    const next = pins.includes(href) ? pins.filter((pin) => pin !== href) : [...pins, href].slice(-MAX_PINS);
    setPins(next);
    remember({ pins: next });
  }

  /**
   * Up and down move between the rows; right opens a group or an entry's sub-pages, left closes them (or goes to the
   * entry from one of its sub-pages, or to the group from one of its pages).
   */
  function onArrow(event: KeyboardEvent<HTMLElement>) {
    if (!["ArrowDown", "ArrowUp", "Home", "End", "ArrowRight", "ArrowLeft"].includes(event.key)) return;
    const target = event.target as HTMLElement;
    if (!target.hasAttribute("data-nav-row")) return;
    const rows = rowsOf(event.currentTarget);
    const at = rows.indexOf(target);
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      const open = event.key === "ArrowRight";
      const group = target.getAttribute("data-nav-group");
      const parent = target.getAttribute("data-nav-parent");
      const under = target.getAttribute("data-nav-under");
      if (group) toggleGroup(group, open);
      else if (parent && (open || shownSubs(parent))) toggleSubs(parent, open);
      else if (!open && under) rows.find((row) => row.getAttribute("data-nav-parent") === under)?.focus();
      else {
        const owner = target.closest("ul")?.previousElementSibling as HTMLElement | null;
        if (open || !owner?.hasAttribute("data-nav-row")) return;
        owner.focus();
      }
      event.preventDefault();
      return;
    }
    const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : event.key === "ArrowDown" ? Math.min(rows.length - 1, at + 1) : Math.max(0, at - 1);
    rows[next]?.focus();
    event.preventDefault();
  }

  const matches = search.trim() ? filterMenu(menu, search) : null;
  const pinned = pins.map((href) => all.find((item) => item.href === href)).filter((item): item is MenuEntry => Boolean(item));
  const entry = (item: MenuEntry, { label = item.title, icon, pin = false, sub = false, fold = false, deep = false }: { label?: string; icon?: MenuIconName; pin?: boolean; sub?: boolean; fold?: boolean; deep?: boolean } = {}) => {
    const shown = fold && shownSubs(item.href);
    return (
      <div className="group flex items-center gap-1">
        <Link href={item.href} data-nav-row data-nav-sub={sub ? "" : undefined} data-nav-under={sub ? item.parent : undefined} data-nav-parent={fold ? item.href : undefined}
          aria-expanded={fold ? shown : undefined} onClick={() => setOpen(false)} aria-current={item === current ? "page" : undefined}
          className={`${ROW} min-w-0 ${sub ? `md:min-h-9 md:py-1.5 ${deep ? "pl-11" : "pl-7"} md:text-[13px]` : ""} ${item === current ? ACTIVE : IDLE}`}>
          {icon && <MenuGlyph name={icon} className="h-5 w-5 shrink-0" />}
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{label}</span>
          <Badge value={item.badge} />
        </Link>
        {fold && (
          <button type="button" data-nav-fold={item.href} onClick={() => toggleSubs(item.href)} aria-expanded={shown}
            aria-label={`${shown ? "Hide" : "Show"} the pages under ${item.title}`}
            className="shrink-0 rounded-md p-3 text-fg-muted hover:bg-surface-sunken focus-visible:outline-accent md:p-2">
            <ChevronDown className={`h-4 w-4 ${shown ? "rotate-180" : ""}`} />
          </button>
        )}
        {pin && (
          <button type="button" onClick={() => togglePin(item.href)} aria-pressed={pins.includes(item.href)}
            aria-label={`${pins.includes(item.href) ? "Unpin" : "Pin"} ${item.label}`}
            className="hidden shrink-0 rounded-md p-2 text-fg-subtle hover:bg-surface-sunken focus-visible:outline-accent md:inline-flex">
            <MenuGlyph name="pin" filled={pins.includes(item.href)} className="h-4 w-4" />
          </button>
        )}
      </div>
    );
  };

  return (
    <aside className="sticky top-chrome z-40 border-b border-line bg-canvas md:z-auto md:h-[calc(100dvh-var(--spacing-chrome))] md:w-64 md:overflow-y-auto md:border-b-0 md:border-r">
      {/* Phones (UI plan phase 1, D-331): the Menu bar stays at the top while the page scrolls and names the page open. */}
      <button ref={menuButton} type="button" aria-expanded={open} aria-controls="admin-nav" onClick={() => setOpen(true)} className={`${ROW} rounded-none md:hidden`}>
        <MenuIcon className="h-5 w-5 shrink-0" /> <span className="shrink-0">Menu</span>
        {current && <span className="min-w-0 truncate font-normal text-fg-muted"><span aria-hidden="true">· </span><span className="sr-only">, now on </span>{current.title}</span>}
      </button>
      <nav id="admin-nav" aria-label="Admin" onKeyDown={(event) => {
          onArrow(event);
          if (event.defaultPrevented) return;
          if (!open || window.matchMedia("(min-width: 768px)").matches) return;
          if (event.key === "Escape") closeMenu();
          if (event.key !== "Tab") return;
          const controls = [...event.currentTarget.querySelectorAll<HTMLElement>("a[href], button, input")]
            .filter((element) => element.getClientRects().length > 0);
          const first = controls[0];
          const last = controls.at(-1);
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
          if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        }}
        className={`${open ? "fixed inset-0 z-40 block overflow-y-auto" : "hidden"} bg-canvas p-3 md:static md:block`}>
        <div className="mb-3 flex items-center justify-between px-3">
          <span className="text-sm font-semibold">MOKS CMS <span className="text-xs font-normal text-fg-subtle">{role}</span></span>
          <button ref={closeButton} type="button" aria-label="Close menu" onClick={closeMenu} className="rounded-md p-2 md:hidden">
            <CloseIcon className="h-5 w-5" />
          </button>
        </div>
        <form role="search" className="mb-2" onSubmit={(event) => {
          event.preventDefault();
          if (matches?.[0]) { router.push(matches[0].entry.href); setOpen(false); }
        }}>
          <input type="search" aria-label="Filter the menu" placeholder="Filter menu" value={search} onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Escape" && search) { event.stopPropagation(); setSearch(""); } }}
            className="min-h-10 w-full rounded-md border border-line bg-surface px-3 text-sm" />
        </form>
        {matches ? (
          matches.length ? (
            <ul>{matches.map(({ entry: item }) => <li key={item.href}>{entry(item, { label: item.label })}</li>)}</ul>
          ) : <p role="status" className="px-3 py-2 text-sm text-fg-subtle">No page matches “{search.trim()}”.</p>
        ) : (
          <ul className="space-y-1">
            {pinned.map((item) => <li key={item.href}>{entry(item, { label: item.label, icon: "pin", pin: true })}</li>)}
            {groups.map((group) => {
              const shown = selectedGroup === group.id;
              const id = `admin-nav-${group.id}`;
              return (
                <li key={group.id} data-group={group.id}>
                  <button type="button" data-nav-row data-nav-group={group.id} aria-expanded={shown} aria-controls={id} onClick={() => toggleGroup(group.id)} className={`${ROW} ${activeGroup === group.id ? ACTIVE : IDLE}`}>
                    <MenuGlyph name={group.icon} className="h-5 w-5 shrink-0" />
                    <span className="flex-1">{group.label}</span>
                    {!shown && <Badge value={group.items.reduce((total, item) => total + (item.badge ?? 0), 0)} />}
                    <ChevronDown className={`h-4 w-4 shrink-0 ${shown ? "rotate-180" : ""}`} />
                  </button>
                  <ul id={id} hidden={!shown} className="ml-5 border-l border-line pl-2">
                    {group.items.map((item) => (
                      <li key={item.href} hidden={item.parent ? hiddenEntry(item) : undefined}>
                        {entry(item, { pin: true, sub: !!item.parent, fold: parents.has(item.href), deep: (item.depth ?? 0) > 1 })}
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ul>
        )}
        {account && <div className="mt-4 border-t border-line p-3 text-sm">{account}</div>}
      </nav>
    </aside>
  );
}
