"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown, CloseIcon, MenuIcon } from "@/components/icons";
import { arrangeMenu, currentOf, filterMenu, MAX_PINS, NAV_PREFS_COOKIE, writeNavPrefs, type MenuEntry, type MenuIconName, type NavItem, type NavPrefs } from "@/lib/admin-menu";
import { MenuGlyph } from "./menu-icons";

export type { NavItem };
/** Where the open group was kept before D-211 (now in the preferences cookie); read once so nobody loses their choice. */
export const NAV_STORE_KEY = "admin-nav-open-v3";

const GROUPS = [
  { id: "editorial", label: "Editorial", icon: "editorial", from: ["calendar"] },
  { id: "content", label: "Content", icon: "posts", from: ["posts", "pages", "media", "comments"] },
  { id: "insights", label: "SEO & Insights", icon: "insights", from: ["keywords", "seo"] },
  { id: "automation", label: "Automation", icon: "ai", from: ["ai"] },
  { id: "operations", label: "Operations", icon: "tools", from: ["tools", "practice"] },
  { id: "settings", label: "Settings", icon: "settings", from: ["settings", "users", "billing", "appearance"] },
] satisfies { id: string; label: string; icon: MenuIconName; from: string[] }[];

const ROW = "flex min-h-10 w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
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

export function AdminSidebar({ items, role, account, prefs }: { items: NavItem[]; role?: string; account?: ReactNode; prefs?: NavPrefs }) {
  const pathname = usePathname();
  const query = useSearchParams();
  const router = useRouter();
  const menu = arrangeMenu(items);
  const all = menu.groups.flatMap((group) => group.items);
  const current = currentOf(menu.help ? [...all, menu.help] : all, pathname, query);
  // The item whose children hold the current page (Editorial → Settings → an area) opens with it.
  const currentParent = all.find((item) => item.children?.some((child) => child === current))?.href;
  const dashboard = all.find((item) => item.href === "/admin");
  const groups = GROUPS.map((group) => ({
    ...group,
    items: menu.groups.filter((entry) => group.from.includes(entry.id) || (group.id === "operations" && entry.id.startsWith("more-"))).flatMap((entry) => entry.items),
  })).filter((group) => group.items.length > 0);
  const activeGroup = groups.find((group) => group.items.some((item) => item === current || item.children?.includes(current!)))?.id;
  const address = `${pathname} ${current?.href ?? ""}`;
  const [previousAddress, setPreviousAddress] = useState(address);
  const [expanded, setExpanded] = useState<string | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [pins, setPins] = useState(prefs?.pins ?? []);
  const [openItems, setOpenItems] = useState<string[]>(prefs?.open ?? []);
  // An item holding the current page that the person closed anyway (until the next page).
  const [closedParent, setClosedParent] = useState<string | null>(null);
  // The groups a person may open: a choice kept in the cookie that names none of them counts as none.
  const savedGroup = prefs?.group === null || groups.some((group) => group.id === prefs?.group) ? prefs?.group : undefined;
  const choices = useRef<NavPrefs>({ rail: prefs?.rail ?? false, pins: prefs?.pins ?? [], sections: prefs?.sections, group: savedGroup, open: prefs?.open });
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  // The group holding the current page, else the one the person left open (cookie), else none.
  const selectedGroup = expanded === undefined ? (activeGroup ?? savedGroup ?? null) : expanded;

  useEffect(() => {
    // Before D-211 the open group was kept in this browser's storage: carry it over to the cookie once.
    try {
      const saved = localStorage.getItem(NAV_STORE_KEY);
      if (saved === null) return;
      localStorage.removeItem(NAV_STORE_KEY);
      if (savedGroup !== undefined || !groups.some((group) => group.id === saved)) return;
      choices.current = { ...choices.current, group: saved };
      savePrefs(choices.current);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- apply the carried-over choice after hydration
      if (!activeGroup) setExpanded(saved);
    } catch {
      // The sidebar still works with storage disabled.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on mount
  }, []);

  if (address !== previousAddress) {
    setPreviousAddress(address);
    setExpanded(undefined);
    setClosedParent(null);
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

  const itemOpen = (href: string) => openItems.includes(href) || currentParent === href;
  const shownItem = (href: string) => itemOpen(href) && closedParent !== href;
  function toggleItem(href: string, open = !shownItem(href)) {
    // Closing the item that holds the current page closes it for now; the next page opens it again.
    const next = open ? [...new Set([...openItems, href])] : openItems.filter((h) => h !== href);
    setOpenItems(next);
    if (!open && currentParent === href) setClosedParent(href);
    else if (open) setClosedParent(null);
    remember({ open: next });
  }

  function togglePin(href: string) {
    const next = pins.includes(href) ? pins.filter((pin) => pin !== href) : [...pins, href].slice(-MAX_PINS);
    setPins(next);
    remember({ pins: next });
  }

  /** Up and down move between the rows; right opens a group or an item with children, left closes it (or goes to its parent). */
  function onArrow(event: KeyboardEvent<HTMLElement>) {
    if (!["ArrowDown", "ArrowUp", "Home", "End", "ArrowRight", "ArrowLeft"].includes(event.key)) return;
    const target = event.target as HTMLElement;
    if (!target.hasAttribute("data-nav-row")) return;
    const rows = rowsOf(event.currentTarget);
    const at = rows.indexOf(target);
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      const open = event.key === "ArrowRight";
      const group = target.getAttribute("data-nav-group");
      const item = target.getAttribute("data-nav-item");
      if (group) toggleGroup(group, open);
      else if (item) toggleItem(item, open);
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
  const entry = (item: MenuEntry, { label = item.title, icon, pin = false }: { label?: string; icon?: MenuIconName; pin?: boolean } = {}) => (
    <div className="group flex items-center gap-1">
      <Link href={item.href} data-nav-row onClick={() => setOpen(false)} aria-current={item === current ? "page" : undefined} className={`${ROW} min-w-0 ${item === current ? ACTIVE : IDLE}`}>
        {icon && <MenuGlyph name={icon} className="h-5 w-5 shrink-0" />}
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{label}</span>
        <Badge value={item.badge} />
      </Link>
      {pin && (
        <button type="button" onClick={() => togglePin(item.href)} aria-pressed={pins.includes(item.href)}
          aria-label={`${pins.includes(item.href) ? "Unpin" : "Pin"} ${item.label}`}
          className="shrink-0 rounded-md p-2 text-fg-subtle hover:bg-surface-sunken focus-visible:outline-accent">
          <MenuGlyph name="pin" filled={pins.includes(item.href)} className="h-4 w-4" />
        </button>
      )}
    </div>
  );

  /** An item with children (Editorial → Settings): a button that opens its list, not a link of its own. */
  const parent = (item: MenuEntry) => {
    const shown = shownItem(item.href);
    const id = `admin-nav-item-${item.href.replace(/[^a-z0-9]+/gi, "-")}`;
    const holdsCurrent = currentParent === item.href;
    return (
      <>
        <button type="button" data-nav-row data-nav-item={item.href} aria-expanded={shown} aria-controls={id} onClick={() => toggleItem(item.href)} className={`${ROW} ${holdsCurrent && !shown ? ACTIVE : IDLE}`}>
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{item.title}</span>
          <ChevronDown className={`h-4 w-4 shrink-0 ${shown ? "rotate-180" : ""}`} />
        </button>
        <ul id={id} data-nav-children hidden={!shown} aria-label={item.title} className="ml-3 border-l border-line pl-2">
          {item.children!.map((child) => <li key={child.href}>{entry(child)}</li>)}
        </ul>
      </>
    );
  };

  return (
    <aside className="border-b border-line bg-canvas md:sticky md:top-chrome md:h-[calc(100dvh-var(--spacing-chrome))] md:w-64 md:overflow-y-auto md:border-b-0 md:border-r">
      <button ref={menuButton} type="button" aria-expanded={open} aria-controls="admin-nav" onClick={() => setOpen(true)} className={`${ROW} md:hidden`}>
        <MenuIcon className="h-5 w-5" /> Menu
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
            {dashboard && <li>{entry(dashboard, { icon: "dashboard" })}</li>}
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
                    {group.items.map((item) => <li key={item.href}>{item.children?.length ? parent(item) : entry(item, { pin: true })}</li>)}
                  </ul>
                </li>
              );
            })}
            {menu.help && <li>{entry(menu.help, { label: "Help", icon: "help" })}</li>}
          </ul>
        )}
        {account && <div className="mt-4 border-t border-line p-3 text-sm">{account}</div>}
      </nav>
    </aside>
  );
}
