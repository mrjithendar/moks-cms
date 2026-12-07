"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, CloseIcon, MenuIcon } from "@/components/icons";
import { arrangeMenu, currentOf, filterMenu, MAX_PINS, NAV_PREFS_COOKIE, writeNavPrefs, type MenuEntry, type MenuIconName, type NavItem, type NavPrefs } from "@/lib/admin-menu";
import { MenuGlyph } from "./menu-icons";

export type { NavItem };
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

function savePins(pins: string[]) {
  try {
    document.cookie = `${NAV_PREFS_COOKIE}=${writeNavPrefs({ rail: false, pins })}; path=/admin; max-age=31536000; samesite=lax${location.protocol === "https:" ? "; secure" : ""}`;
  } catch {
    // Pins still work until this page is reloaded.
  }
}

export function AdminSidebar({ items, role, account, prefs }: { items: NavItem[]; role?: string; account?: ReactNode; prefs?: NavPrefs }) {
  const pathname = usePathname();
  const query = useSearchParams();
  const router = useRouter();
  const menu = arrangeMenu(items);
  const all = menu.groups.flatMap((group) => group.items);
  const current = currentOf(menu.help ? [...all, menu.help] : all, pathname, query);
  const dashboard = all.find((item) => item.href === "/admin");
  const groups = GROUPS.map((group) => ({
    ...group,
    items: menu.groups.filter((entry) => group.from.includes(entry.id) || (group.id === "operations" && entry.id.startsWith("more-"))).flatMap((entry) => entry.items),
  })).filter((group) => group.items.length > 0);
  const activeGroup = groups.find((group) => group.items.some((item) => item === current))?.id;
  const address = `${pathname} ${current?.href ?? ""}`;
  const [previousAddress, setPreviousAddress] = useState(address);
  const [expanded, setExpanded] = useState<string | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [pins, setPins] = useState(prefs?.pins ?? []);
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const selectedGroup = expanded === undefined ? activeGroup : expanded;

  useEffect(() => {
    try {
      const saved = localStorage.getItem(NAV_STORE_KEY);
      if (saved && !activeGroup) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- load this browser's preference after hydration
        setExpanded(saved);
      }
    } catch {
      // The sidebar still works with storage disabled.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- restore the preference only on mount
  }, []);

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

  function toggleGroup(id: string) {
    const next = selectedGroup === id ? null : id;
    setExpanded(next);
    try {
      if (next) localStorage.setItem(NAV_STORE_KEY, next);
      else localStorage.removeItem(NAV_STORE_KEY);
    } catch {
      // The current choice still applies until navigation.
    }
  }

  function togglePin(href: string) {
    const next = pins.includes(href) ? pins.filter((pin) => pin !== href) : [...pins, href].slice(-MAX_PINS);
    setPins(next);
    savePins(next);
  }

  const matches = search.trim() ? filterMenu(menu, search) : null;
  const pinned = pins.map((href) => all.find((item) => item.href === href)).filter((item): item is MenuEntry => Boolean(item));
  const entry = (item: MenuEntry, { label = item.title, icon, pin = false }: { label?: string; icon?: MenuIconName; pin?: boolean } = {}) => (
    <div className="group flex items-center gap-1">
      <Link href={item.href} onClick={() => setOpen(false)} aria-current={item === current ? "page" : undefined} className={`${ROW} min-w-0 ${item === current ? ACTIVE : IDLE}`}>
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

  return (
    <aside className="border-b border-line bg-canvas md:sticky md:top-chrome md:h-[calc(100dvh-var(--spacing-chrome))] md:w-64 md:overflow-y-auto md:border-b-0 md:border-r">
      <button ref={menuButton} type="button" aria-expanded={open} aria-controls="admin-nav" onClick={() => setOpen(true)} className={`${ROW} md:hidden`}>
        <MenuIcon className="h-5 w-5" /> Menu
      </button>
      <nav id="admin-nav" aria-label="Admin" onKeyDown={(event) => {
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
                  <button type="button" aria-expanded={shown} aria-controls={id} onClick={() => toggleGroup(group.id)} className={`${ROW} ${activeGroup === group.id ? ACTIVE : IDLE}`}>
                    <MenuGlyph name={group.icon} className="h-5 w-5 shrink-0" />
                    <span className="flex-1">{group.label}</span>
                    {!shown && <Badge value={group.items.reduce((total, item) => total + (item.badge ?? 0), 0)} />}
                    <ChevronDown className={`h-4 w-4 shrink-0 ${shown ? "rotate-180" : ""}`} />
                  </button>
                  <ul id={id} hidden={!shown} className="ml-5 border-l border-line pl-2">
                    {group.items.map((item) => <li key={item.href}>{entry(item, { pin: true })}</li>)}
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
