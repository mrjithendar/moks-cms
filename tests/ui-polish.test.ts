import { describe, expect, it } from "vitest";
import { MERMAID_PALETTE, mermaidConfig } from "@/lib/mermaid-theme";
import { socialLabel } from "@/lib/social-label";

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
