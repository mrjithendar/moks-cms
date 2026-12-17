import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * Model choices have one home (owner spec, 15 Dec: pages only pick a named model from the central LiteLLM list; D-110:
 * which provider and model answer is set in LiteLLM, never in moks-cms). The last two places that took a typed model
 * name, the alt text vision model and the AI visibility aliases, now pick from what LiteLLM lists and keep a value
 * saved before that LiteLLM no longer lists.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }), usePathname: () => "/admin/settings", useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const { GROUPS } = await import("@/lib/runtime-settings");
const { ALIAS_FIELDS, FIELD_HELP } = await import("@/lib/seo-intel/settings-meta");
const { AliasField, aliasOptions } = await import("@/components/seo/AliasPicker");

describe("model choices pick from LiteLLM's list", () => {
  it("every runtime setting that names a model is an alias pick", () => {
    // MODEL_OPT_* are the model-optimisation trials' switch and limits (D-435), not model names.
    const models = GROUPS.flatMap((g) => g.fields).filter((f) => (/MODEL/.test(f.env) && !/^MODEL_OPT_/.test(f.env)) || /LiteLLM alias/i.test(f.label));
    expect(models.map((f) => f.env)).toContain("MEDIA_ALT_TEXT_MODEL");
    for (const f of models) expect(f.alias, f.env).toBe(true);
  });

  it("the AI visibility aliases are alias picks, and no SEO setting help asks for a typed model name", () => {
    const aliasHelp = Object.keys(FIELD_HELP).filter((k) => /^LiteLLM alias/.test(FIELD_HELP[k] ?? ""));
    expect(aliasHelp.length).toBeGreaterThan(0);
    for (const k of aliasHelp) expect(ALIAS_FIELDS.has(k), k).toBe(true);
  });

  it("the SEO settings form draws those aliases as a select, not a text box", async () => {
    const { SettingsForm } = await import("@/components/seo/SettingsForm");
    const { DEFAULT_SEO_SETTINGS, publicSettings } = await import("@/lib/seo-intel/settings");
    const base = publicSettings(DEFAULT_SEO_SETTINGS) as unknown as { aiVisibility: { aliases: Record<string, string> } };
    const initial = { ...base, aiVisibility: { ...base.aiVisibility, aliases: { ...base.aiVisibility.aliases, claude: "claude-search" } } };
    const html = renderToStaticMarkup(<SettingsForm initial={initial as never} only="ai" />);
    expect(html).toMatch(/<select[^>]*id="seo-aiVisibility-aliases-claude"/);
    expect(html).not.toMatch(/<input[^>]*id="seo-aiVisibility-aliases-claude"/);
    expect(html).toContain("claude-search"); // the saved value is kept while the list loads
  });

  it("a whole-form alias field posts its value from a hidden input, so a save before the list loads keeps it", () => {
    const html = renderToStaticMarkup(<AliasField id="f-MEDIA_ALT_TEXT_MODEL" name="MEDIA_ALT_TEXT_MODEL" defaultValue="vision-alias" />);
    expect(html).toMatch(/<input type="hidden" name="MEDIA_ALT_TEXT_MODEL" value="vision-alias"/);
    expect(html).not.toMatch(/<select[^>]*name=/);
  });

  it("a value LiteLLM no longer lists is kept and marked", () => {
    expect(aliasOptions(["a", "b"], "gone")[0]).toEqual({ value: "gone", label: "gone (not listed by LiteLLM)", missing: true });
    expect(aliasOptions(["a", "b"], "a").map((o) => o.value)).toEqual(["a", "b"]);
  });

  it("the runtime settings form uses the alias field for alias settings", () => {
    const src = readFileSync("src/components/admin/RuntimeSettings.tsx", "utf8");
    expect(src).toMatch(/f\.alias \? \(\s*<AliasField/);
  });
});
