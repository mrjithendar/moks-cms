import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { schema } from "@/db";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

/**
 * One site time zone, changed in one place (owner spec, 15 Dec): Appearance → General → Dates. The schedule and content
 * flow forms read it and keep no time zone field of their own; a record saved earlier in another zone keeps it until
 * someone chooses the site's, so no run moves by itself.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }), usePathname: () => "/admin/crewai/flows", useSearchParams: () => new URLSearchParams(), redirect: () => {}, notFound: () => {} }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
const admin: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
vi.mock("@/lib/session", () => ({ getSessionUser: async () => admin, requireRole: async () => admin, requireUser: async () => admin }));

const { SiteTimeZone, SITE_TIME_ZONE_HOME } = await import("@/components/admin/SiteTimeZone");
const ROOT = path.resolve(import.meta.dirname, "..");
const read = (f: string) => readFileSync(path.join(ROOT, f), "utf8");

beforeAll(async () => {
  const db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
});

describe("one site time zone", () => {
  it("shows the site's zone read only with the way to Appearance; an older record keeps its own until someone switches", () => {
    const same = renderToStaticMarkup(<SiteTimeZone id="tz" value="Asia/Kolkata" site="Asia/Kolkata" onChange={() => {}} />);
    expect(same).toContain("Asia/Kolkata, the site&#x27;s time zone");
    expect(same).toContain(`href="${SITE_TIME_ZONE_HOME.href}"`);
    expect(same).not.toContain("<input");
    expect(same).not.toContain("<button");
    const older = renderToStaticMarkup(<SiteTimeZone id="tz" value="Etc/UTC" site="Asia/Kolkata" onChange={() => {}} />);
    expect(older).toContain("Etc/UTC, kept from when this was saved");
    expect(older).toContain("Use the site&#x27;s time zone (Asia/Kolkata)");
    expect(older).not.toContain("<input");
    expect(SITE_TIME_ZONE_HOME.href).toBe("/admin/appearance?section=general");
    expect(read("src/app/admin/appearance/panels.tsx")).toContain('path="general.timezone"'); // the one place it is edited
  });

  it("the schedule and content flow forms keep no time zone field of their own", () => {
    for (const f of ["src/components/crewai/ScheduleControls.tsx", "src/components/news/JobEditor.tsx"]) {
      const src = read(f);
      expect(src, f).toContain("<SiteTimeZone");
      expect(src, f).not.toMatch(/setTimezone\(e\.target\.value\)|set\("timezone", e\.target\.value\)/);
      expect(src, f).not.toContain('label="Time zone"');
    }
  });

  it("a new content flow starts in the site's time zone", async () => {
    const { getPublishedConfig } = await import("@/lib/site-config/store");
    const site = (await getPublishedConfig()).config.general.timezone;
    const Page = (await import("@/app/admin/crewai/flows/content/[id]/page")).default as unknown as (p: { params: Promise<{ id: string }> }) => Promise<React.ReactElement>;
    // The editor's schedule fields sit on a tab of their own, so read what the page hands the editor.
    const find = (n: unknown): { initial: { timezone: string }; siteTimeZone: string } | null => {
      const el = n as { props?: Record<string, unknown> } | null;
      if (!el || typeof el !== "object") return null;
      if (Array.isArray(n)) return n.map(find).find(Boolean) ?? null;
      if (el.props && "siteTimeZone" in el.props) return el.props as never;
      return find(el.props?.children);
    };
    const editor = find(await Page({ params: Promise.resolve({ id: "new" }) }));
    expect(editor?.siteTimeZone).toBe(site);
    expect(editor?.initial.timezone).toBe(site);
  });
});
