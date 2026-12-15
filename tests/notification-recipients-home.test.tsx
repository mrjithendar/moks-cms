import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { schema } from "@/db";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

/**
 * Who receives the editorial emails has one editable home (owner spec, 15 Dec: every setting lives in exactly one
 * place): Settings → Email & notifications → Sender & notifications. Editorial Settings' Reports and AI & drafts
 * areas show the two lists read only with a link, keep their on/off switches, and cannot overwrite the lists.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }), usePathname: () => "/admin/settings/email", useSearchParams: () => new URLSearchParams(), redirect: () => {}, notFound: () => {} }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
const admin: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
vi.mock("@/lib/session", () => ({ getSessionUser: async () => admin, requireRole: async () => admin, requireUser: async () => admin }));

const { DEFAULT_SEO_SETTINGS, getSeoSettings, publicSettings, saveSeoSettings } = await import("@/lib/seo-intel/settings");
const { MOVED_FIELDS } = await import("@/lib/seo-intel/settings-meta");
const { settingsHref } = await import("@/lib/settings-areas");

beforeAll(async () => {
  const db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
});

const doc = () => {
  const { llmKeySet: _k, ...d } = publicSettings(DEFAULT_SEO_SETTINGS) as unknown as Record<string, unknown>;
  void _k;
  return d;
};

describe("one home for the editorial email recipients", () => {
  it("names both lists, each a real field, with the same home in Email & notifications", () => {
    expect(Object.keys(MOVED_FIELDS).sort()).toEqual(["drafts.digest.recipients", "reports.recipients"]);
    for (const m of Object.values(MOVED_FIELDS)) expect(m.href).toBe(settingsHref("email-sender", "notification-recipients"));
  });

  it("saves the lists by their dotted paths only, and an Editorial area saved as a whole keeps them", async () => {
    await saveSeoSettings(doc(), "admin");
    await saveSeoSettings({ only: ["reports.recipients", "drafts.digest.recipients"], "reports.recipients": ["Ops@Example.com"], "drafts.digest.recipients": ["editor@example.com"] }, "admin");
    let s = await getSeoSettings();
    expect(s.reports.recipients).toEqual(["ops@example.com"]);
    expect(s.drafts.digest.recipients).toEqual(["editor@example.com"]);
    expect(s.reports.emailEnabled).toBe(DEFAULT_SEO_SETTINGS.reports.emailEnabled); // the rest of the section untouched

    // The Reports area, loaded before that save, sends its whole section: the switch changes, the stored list stays.
    const staleReports = { ...DEFAULT_SEO_SETTINGS.reports, emailEnabled: true, recipients: [] };
    const staleDrafts = { ...DEFAULT_SEO_SETTINGS.drafts, digest: { ...DEFAULT_SEO_SETTINGS.drafts.digest, enabled: false, recipients: ["someone@example.com"] } };
    await saveSeoSettings({ only: ["reports", "drafts"], reports: staleReports, drafts: staleDrafts }, "admin");
    s = await getSeoSettings();
    expect(s.reports.emailEnabled).toBe(true);
    expect(s.drafts.digest.enabled).toBe(false);
    expect(s.reports.recipients).toEqual(["ops@example.com"]);
    expect(s.drafts.digest.recipients).toEqual(["editor@example.com"]);

    // Bad addresses are refused, and a path that is not a field is not a name to save.
    await expect(saveSeoSettings({ only: ["reports.recipients"], "reports.recipients": ["not an address"] }, "admin")).rejects.toThrow(/not valid/);
    await expect(saveSeoSettings({ only: ["reports.nope"], "reports.nope": [] }, "admin")).rejects.toThrow(/not valid/);
    await expect(saveSeoSettings({ only: ["reports.recipients"] }, "admin")).rejects.toThrow(/not valid/);
  });

  it("Editorial Settings shows the lists read only with the way to their home; no input for them is left", async () => {
    const { SettingsForm } = await import("@/components/seo/SettingsForm");
    const initial = { ...publicSettings(DEFAULT_SEO_SETTINGS), reports: { ...DEFAULT_SEO_SETTINGS.reports, recipients: ["ops@example.com"] } };
    const reports = renderToStaticMarkup(<SettingsForm initial={initial} only="reports" />);
    expect(reports).toContain('data-moved-field="reports.recipients"');
    expect(reports).toContain("ops@example.com");
    expect(reports).toContain(`href="${settingsHref("email-sender", "notification-recipients").replaceAll("&", "&amp;")}"`);
    expect(reports).not.toContain('id="seo-reports-recipients"');
    expect(reports).toContain('id="seo-reports-emailEnabled"'); // the switch stays
    const ai = renderToStaticMarkup(<SettingsForm initial={initial} only="ai" />);
    expect(ai).toContain('data-moved-field="drafts.digest.recipients"');
    expect(ai).not.toContain('id="seo-drafts-digest-recipients"');
    expect(ai).toContain('id="seo-drafts-digest-enabled"');
  });

  it("Sender & notifications holds the one form for both lists", async () => {
    type PageFn = (props: { params: Promise<{ category: string }>; searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement>;
    const Page = (await import("@/app/admin/settings/[category]/page")).default as unknown as PageFn;
    const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ category: "email" }), searchParams: Promise.resolve({ section: "email-sender" }) }));
    expect(html).toContain('id="notification-recipients"');
    expect(html).toContain('id="recipients-reports-recipients"');
    expect(html).toContain('id="recipients-drafts-digest-recipients"');
    expect(html).toContain("ops@example.com");
    expect(html).toContain("Save recipients");
  });

  it("the settings reference says where the lists are changed", async () => {
    const { settingsReference } = await import("@/lib/user-guide-settings");
    const groups = settingsReference();
    const home = groups.find((g) => g.id === "email-recipients");
    expect(home?.href).toBe(settingsHref("email-sender", "notification-recipients"));
    const row = groups.flatMap((g) => g.rows).find((r) => r.key === "reports.recipients");
    expect(row?.help).toContain("Email & notifications");
  });
});
