import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));

const { LabBrandView } = await import("@/app/admin/settings/sections/lab-brand");
const { DEFAULT_BRAND, POSITIONS } = await import("@/lib/lab-brand/settings");

const version = (n: number, active: boolean, over: Partial<typeof DEFAULT_BRAND> = {}) => ({
  version: n,
  digest: `${n}`.repeat(64).slice(0, 64),
  active,
  note: n === 2 ? "Top left for charts" : null,
  createdBy: "owner@example.com",
  createdAt: new Date("2026-12-17T06:00:00Z"),
  settings: { ...DEFAULT_BRAND, ...over, logo: null },
});

describe("Lab settings → MOKS-Labs branding (KAN-197, D-431)", () => {
  it("shows the editor with defaults, live preview frames and no versions before the first save", () => {
    const html = renderToStaticMarkup(<LabBrandView data={{ active: null, versions: [], defaults: DEFAULT_BRAND, pipeline: "moks-labs-brand/v1", activeVersion: 0, error: null }} />);
    expect(html).toContain("MOKS-Labs branding");
    expect(html).toContain("On · version 0");
    expect(html).toContain('data-testid="lab-brand-editor"');
    expect(html).toContain('value="MOKS-Labs"');
    expect(html).toMatch(/Opacity: (<!-- -->)?45(<!-- -->)?%/);
    for (const f of ["light, desktop", "dark, desktop", "light, mobile", "dark, mobile"]) expect(html).toContain(f);
    for (const p of POSITIONS) expect(html).toContain(`value="${p}"`);
    expect(html).not.toContain("Use this version");
  });

  it("lists versions with rollback for the inactive ones and shows a paused state", () => {
    const html = renderToStaticMarkup(
      <LabBrandView data={{ active: version(2, true, { enabled: false, position: "top-left" }), versions: [version(2, true, { enabled: false, position: "top-left" }), version(1, false, { attribution: { enabled: true, text: "jithendar.com" } })], defaults: DEFAULT_BRAND, pipeline: "moks-labs-brand/v1", activeVersion: 2, error: null }} />,
    );
    expect(html).toContain("paused");
    expect(html).toContain("Top left for charts");
    expect(html).toContain("jithendar.com");
    expect(html.match(/Use this version/g)).toHaveLength(1);
  });

  it("says so when the settings cannot be read", () => {
    const html = renderToStaticMarkup(<LabBrandView data={{ active: null, versions: [], defaults: DEFAULT_BRAND, pipeline: "", activeVersion: 0, error: "The branding settings could not be read (is migration 0139 applied?)." }} />);
    expect(html).toContain("migration 0139");
    expect(html).not.toContain("lab-brand-editor");
  });
});
