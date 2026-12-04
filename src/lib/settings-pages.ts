/**
 * Admin settings (D-169): the pages a group's settings are about, listed after the group's sections. Those pages hold
 * records and run operations (invoices, backups, the cache…) and keep their own addresses and menu entries; the
 * settings stay in the group (docs/SETTINGS.md, rule 2). Pure, so the page and the tests share it.
 */

import type { SettingsCategoryId } from "./settings-areas";

export type RelatedPage = { href: string; label: string; description: string };
export type RelatedPages = { title: string; description: string; pages: readonly RelatedPage[] };

export const SETTINGS_RELATED_PAGES: Partial<Record<SettingsCategoryId, RelatedPages>> = {
  payments: {
    title: "Billing records",
    description: "Invoices and payments are records with pages of their own (Billing in the menu).",
    pages: [
      { href: "/admin/invoices", label: "Invoices", description: "Bill a client, take payment through a Razorpay link, and keep every invoice as a PDF." },
      { href: "/admin/payments", label: "Payments", description: "Paid calls and invoice payments received through Razorpay." },
    ],
  },
  system: {
    title: "Tools & utilities",
    description: "The tools that look after the site (Tools in the menu). They run operations and keep records; what they do on their own is set above.",
    pages: [
      { href: "/admin/system", label: "Site health", description: "Live dependency checks and every data import run." },
      { href: "/admin/cache", label: "Cache", description: "See the page cache, clear it on every server, and purge Cloudflare." },
      { href: "/admin/backups", label: "Backups", description: "Complete backups of the site: make, download, verify, restore." },
      { href: "/admin/export", label: "Export & import", description: "Posts and pages as Markdown or JSON files, and importing such files as drafts." },
      { href: "/admin/sync", label: "Data sync", description: "Search Console, GA4 and the other data imports: runs and their results." },
      { href: "/admin/database", label: "Database", description: "Connection, table sizes, maintenance and a read-only browser." },
      { href: "/admin/audit", label: "Audit log", description: "Every change and every sign-in attempt." },
    ],
  },
};
