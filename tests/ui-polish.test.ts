import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { getAuthor } from "@/lib/content";
import { compileMdx } from "@/lib/mdx/compile";
import { personLd } from "@/lib/seo/jsonld";
import { MERMAID_PALETTE, mermaidConfig } from "@/lib/mermaid-theme";
import { socialLabel } from "@/lib/social-label";
import { FIXTURES } from "./helpers";

describe("socialLabel", () => {
  it("uses each service's own spelling", () => {
    expect(socialLabel("https://github.com/mrjithendar")).toBe("GitHub");
    expect(socialLabel("https://www.linkedin.com/in/someone")).toBe("LinkedIn");
    expect(socialLabel("https://x.com/someone")).toBe("X");
    expect(socialLabel("https://twitter.com/someone")).toBe("X");
  });

  it("keeps a known service's name on its subdomains", () => {
    expect(socialLabel("https://name.substack.com/")).toBe("Substack");
  });

  it("falls back to the bare host, or the text itself when it is not a URL", () => {
    expect(socialLabel("https://www.example.org/me")).toBe("example.org");
    expect(socialLabel("not a url")).toBe("not a url");
  });
});

describe("mermaidConfig", () => {
  it("uses the overridable base theme, strict security and the given font", () => {
    const c = mermaidConfig(false, "Inter, sans-serif");
    expect(c.theme).toBe("base");
    expect(c.securityLevel).toBe("strict");
    expect(c.fontFamily).toBe("Inter, sans-serif");
    expect(c.themeVariables.fontFamily).toBe("Inter, sans-serif");
  });

  it("switches palettes with the site theme", () => {
    expect(mermaidConfig(false).themeVariables.primaryColor).toBe(MERMAID_PALETTE.light.node);
    expect(mermaidConfig(true).themeVariables.primaryColor).toBe(MERMAID_PALETTE.dark.node);
    expect(mermaidConfig(true).themeVariables.darkMode).toBe(true);
  });

  it("only uses hex colours, which is all Mermaid's colour maths reads", () => {
    for (const palette of Object.values(MERMAID_PALETTE)) {
      for (const colour of Object.values(palette)) expect(colour).toMatch(/^#[0-9a-f]{6}$/);
    }
  });
});

describe("section links on headings", () => {
  // The first compile starts Shiki; pay that once.
  beforeAll(() => compileMdx("```bash\nwarm up\n```"), 60_000);

  it("adds a labelled # link to each h2 and h3, and keeps it out of the table of contents", async () => {
    const { Content, headings } = await compileMdx("## Set up the cluster\n\n### Install it\n\n#### Deep detail\n\nText");
    expect(headings.map((h) => h.text)).toEqual(["Set up the cluster", "Install it"]);
    const html = renderToStaticMarkup(createElement(Content));
    expect(html).toContain('<a href="#set-up-the-cluster" class="heading-anchor" aria-label="Link to the section Set up the cluster">#</a>');
    expect(html).toContain('<a href="#install-it" class="heading-anchor"');
    expect(html).not.toContain('href="#deep-detail"');
  });
});

describe("author photo", () => {
  it("is announced as the Person's image only when the site would draw it", async () => {
    const author = (await getAuthor("test-author", FIXTURES))!;
    const withPhoto = (image: string) => personLd({ ...author, frontmatter: { ...author.frontmatter, image } });
    expect(personLd(author).image).toBeUndefined();
    expect(withPhoto("/media/0b7c1f4e-2d3a-4c5b-8e9f-0a1b2c3d4e5f/me.webp").image).toBe("https://jithendar.com/media/0b7c1f4e-2d3a-4c5b-8e9f-0a1b2c3d4e5f/me.webp");
    expect(withPhoto("https://evil.example/tracker.png").image).toBeUndefined();
  });
});

describe("topic counts (UI polish phase 3)", () => {
  it("says “New topic” rather than “1 article” for a thin topic", async () => {
    const { topicCountLabel, TOPIC_COUNT_MIN } = await import("@/lib/topic-count");
    expect(topicCountLabel(0)).toBe("Coverage starting soon");
    expect(topicCountLabel(1)).toBe("New topic");
    expect(topicCountLabel(TOPIC_COUNT_MIN - 1)).toBe("New topic");
    expect(topicCountLabel(TOPIC_COUNT_MIN)).toBe(`${TOPIC_COUNT_MIN} articles`);
    expect(topicCountLabel(22)).toBe("22 articles");
  });
});

describe("hero “Start here” picks (UI polish phase 3)", () => {
  it("defaults to none for configurations saved before the field existed, and allows at most four article paths", async () => {
    const { defaultConfig, siteConfigSchema } = await import("@/lib/site-config/schema");
    const cfg = defaultConfig();
    const hero = cfg.homepage.sections.find((s) => s.type === "hero")!;
    expect(hero.type === "hero" && hero.startHere).toEqual([]);
    const legacy: Record<string, unknown> = { ...hero };
    delete legacy.startHere;
    const withSections = (h: object) => ({ ...cfg, homepage: { ...cfg.homepage, sections: cfg.homepage.sections.map((s) => (s.type === "hero" ? h : s)) } });
    const parsed = siteConfigSchema.safeParse(withSections(legacy));
    expect(parsed.success).toBe(true);
    const parsedHero = parsed.success ? parsed.data.homepage.sections.find((s) => s.type === "hero") : undefined;
    expect(parsedHero && parsedHero.type === "hero" && parsedHero.startHere).toEqual([]);
    expect(siteConfigSchema.safeParse(withSections({ ...hero, startHere: ["/blog/a", "/news/b"] })).success).toBe(true);
    expect(siteConfigSchema.safeParse(withSections({ ...hero, startHere: ["/blog/a", "/blog/b", "/blog/c", "/blog/d", "/blog/e"] })).success).toBe(false);
    expect(siteConfigSchema.safeParse(withSections({ ...hero, startHere: ["https://evil.example/x"] })).success).toBe(false);
  });
});

describe("admin settings shown in readable units and states (UI polish phase 4)", () => {
  it("shows a scaled number in its unit and stores it in the variable's own", async () => {
    const { toShown, toStored } = await import("@/lib/setting-units");
    const mb = { scale: { factor: 1048576, unit: "MB" } };
    expect(toShown(mb, "2097152")).toBe("2");
    expect(toShown(mb, "65536")).toBe("0.0625");
    expect(toStored(mb, "2")).toBe("2097152");
    expect(toStored(mb, "1.5")).toBe("1572864");
    expect(toShown(mb, "")).toBe("");
    expect(toShown({}, "90000")).toBe("90000");
    expect(toStored({ scale: { factor: 1000, unit: "seconds" } }, "90")).toBe("90000");
  });

  it("says “Using defaults” for a group that needs no key, and keeps “Not configured” for one that does", async () => {
    const { groupStatus, source } = await import("@/components/admin/runtime-status");
    const empty = { value: "", hasSecret: false, fromDeployment: undefined, secretInDeployment: false };
    const state = { A: empty, K: empty };
    expect(groupStatus({ fields: [{ env: "A", label: "A", type: "number" }] }, state as never)).toBe("using defaults");
    expect(groupStatus({ fields: [{ env: "A", label: "A", type: "number" }, { env: "K", label: "K", type: "secret" }] }, state as never)).toBe("not configured");
    expect(groupStatus({ fields: [{ env: "A", label: "A", type: "number" }] }, { A: { ...empty, value: "5" } } as never)).toBe("configured");
    expect(source({ type: "number" }, empty as never)).toBe("Using the default.");
    expect(source({ type: "secret" }, empty as never)).toBe("No key stored.");
    expect(source({ type: "number", scale: { factor: 1048576, unit: "MB" } }, { ...empty, fromDeployment: "2097152" } as never)).toBe("From the deployment: 2 MB");
  });

  it("gives every status pill one of the fixed tones", async () => {
    const { PILL_TONES, STATUS_TONE } = await import("@/components/admin/ui");
    expect(STATUS_TONE["using defaults"]).toBe("neutral");
    expect(STATUS_TONE["not working"]).toBe("danger");
    expect(STATUS_TONE.connected).toBe("success");
    for (const tone of Object.values(STATUS_TONE)) expect(PILL_TONES[tone]).toBeTruthy();
    // Status colours come from the tokens, not raw red/emerald/amber/sky classes.
    for (const cls of Object.values(PILL_TONES)) expect(cls).not.toMatch(/\b(red|emerald|amber|sky)-\d/);
  });
});

describe("UTC hour hint (UI polish phase 4)", () => {
  it("shows the saved hour in the site's time zone, with the day it falls on", async () => {
    const { utcHourHint } = await import("@/lib/setting-units");
    const on = new Date("2026-12-05T00:00:00Z");
    expect(utcHourHint(21, "Asia/Kolkata", on)).toBe("21:00 UTC is 02:30 GMT+5:30 (Asia/Kolkata), the next day.");
    expect(utcHourHint(9, "Asia/Kolkata", on)).toBe("09:00 UTC is 14:30 GMT+5:30 (Asia/Kolkata).");
    expect(utcHourHint(3, "America/New_York", on)).toBe("03:00 UTC is 22:00 GMT-5 (America/New_York), the day before.");
    expect(utcHourHint(5, "UTC", on)).toBe("05:00 UTC");
    expect(utcHourHint(24, "Asia/Kolkata", on)).toBe("");
  });
});
