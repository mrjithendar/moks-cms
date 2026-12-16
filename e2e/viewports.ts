/**
 * The widths the admin is checked at (KAN-167): 375 to 1920 px, the range the Calendar must fit without scrolling
 * sideways. Each is a Playwright project (playwright.config.ts); the e2e seed (scripts/e2e-seed.ts) gives each one its
 * own calendar item to approve, so the projects never consume each other's data.
 *
 * "mobile" and "desktop" keep their earlier names because the older specs branch on them; those specs run on these two
 * only, and the four widths in between run the Calendar spec (e2e/calendar-responsive.spec.ts).
 */
export const VIEWPORTS = [
  { name: "mobile", width: 375, height: 812, touch: true },
  { name: "mobile-390", width: 390, height: 844, touch: true },
  { name: "tablet-768", width: 768, height: 1024, touch: false },
  { name: "laptop-1024", width: 1024, height: 768, touch: false },
  { name: "desktop", width: 1440, height: 900, touch: false },
  { name: "wide-1920", width: 1920, height: 1080, touch: false },
] as const;

export type ViewportName = (typeof VIEWPORTS)[number]["name"];

/** The projects that run every spec; the others run the Calendar spec only. */
export const ALL_SPEC_PROJECTS: readonly ViewportName[] = ["mobile", "desktop"];

/** The seeded calendar item a project approves (scripts/e2e-seed.ts creates one per viewport). */
export const approveTitle = (project: string) => `E2E approve on ${project}`;

/**
 * A seeded calendar item with a long title and a long unbroken word (the case that once made rows wider than a phone).
 * At most 110 characters, the post title limit (D-280).
 */
export const LONG_TITLE = "Troubleshooting kube-apiserver-admission-webhook-timeouts-in-multi-tenant-clusters after upgrading the mesh";
