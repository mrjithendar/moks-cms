"use client";

import Link from "@/components/admin/AdminLink";
import { CheckIcon, AlertIcon } from "@/components/icons";
import { Alert, Button } from "@/components/ui/form";
import { checkCustomCss } from "@/lib/site-config/css";
import { BODY_FONTS, CODE_FONTS, DATE_FORMATS, defaultConfig, HEADER_PRESETS, HIRE_CURRENCIES, HIRE_OFFERS, HIRE_UNITS, THEME_PRESETS, TIMEZONES, type SiteConfig } from "@/lib/site-config/schema";
import { AmountField, BannerField, Choice, ColorField, getIn, Grid, ImageField, LinkField, NumberField, Panel, TextField, Toggle, useEditor, useField } from "./fields";
import { OptionalNumberField } from "./fields";
import type { EditorContext as Ctx } from "./AppearanceEditor";
import { SearchPreview } from "@/components/admin/editor/EditorChrome";
import {
  DESCRIPTION_TEMPLATE_MAX,
  displayTitle,
  PAGED_TYPES,
  resolveDescription,
  resolveTitle,
  TEMPLATE_TYPE_LABELS,
  TEMPLATE_TYPES,
  TEMPLATE_VARIABLES,
  TITLE_TEMPLATE_MAX,
  VARIABLE_HELP,
  variablesFor,
  yearIn,
  type TemplateSample,
  type TemplateType,
} from "@/lib/seo/title-templates";

const opts = <T extends string | number>(o: Record<string, string> | [T, string][]) =>
  (Array.isArray(o) ? o : Object.entries(o)).map(([value, label]) => ({ value: value as T, label }));

// --- General ---------------------------------------------------------------------------------------------------

export function GeneralPanel() {
  const maintenance = useField<boolean>("general.maintenance.enabled");
  return (
    <>
      <Panel title="Identity" description="Used in page titles, the header, feeds, structured data and share cards.">
        <Grid>
          <TextField path="general.siteName" label="Site name" max={60} />
          <TextField path="general.publicationName" label="Publication name" max={60} hint="Used in news sitemaps and structured data." />
        </Grid>
        <TextField path="general.tagline" label="Tagline" max={80} hint="Shown on the generated share card." />
        <TextField path="general.description" label="Description" max={200} multiline rows={2} hint="The default meta description and footer text (50–200 characters)." />
      </Panel>
      <Panel title="Dates" description="Applies to every date on the site once published.">
        <Grid>
          <Choice path="general.timezone" label="Editorial time zone" options={TIMEZONES.map((z) => ({ value: z, label: z.replace("_", " ") }))} />
          <Choice path="general.dateFormat" label="Date format" options={opts(DATE_FORMATS)} />
        </Grid>
      </Panel>
      <Panel title="Contact and social profiles" description="Public details. Leave a field empty to hide it.">
        <Grid>
          <TextField path="general.contact.email" label="Public contact email" type="email" max={200} />
          <TextField path="general.contact.location" label="Location" max={80} placeholder="Hyderabad, India" />
          <TextField path="general.social.github" label="GitHub" placeholder="https://github.com/…" />
          <TextField path="general.social.linkedin" label="LinkedIn" placeholder="https://www.linkedin.com/in/…" />
          <TextField path="general.social.x" label="X" placeholder="https://x.com/…" />
          <TextField path="general.social.youtube" label="YouTube" placeholder="https://www.youtube.com/@…" />
          <TextField path="general.social.mastodon" label="Mastodon" placeholder="https://mastodon.social/@…" />
        </Grid>
      </Panel>
      <Panel title="Features">
        <Toggle path="general.features.comments" label="Comments" hint="Signed-in readers can comment and reply under posts. Each post can also lock or close its discussion (Admin → Comments → Discussions)." />
        <Toggle path="general.discussion.requireApproval" label="New reader comments need approval" hint="When on, readers' comments appear after a moderator approves them. Authors' and admins' comments never wait." />
        <NumberField path="general.discussion.editWindowMinutes" label="Readers can edit their comments for" min={0} max={43200} step={30} unit=" min" hint="0 means no time limit. Comments can always be deleted by their author." />
        <Toggle path="general.features.registration" label="Reader sign-up" hint="New accounts by email or Google/GitHub. Existing users can always sign in." />
        <Toggle path="general.features.contactForm" label="Contact form" hint="Shown on /contact; messages arrive in Admin → Messages." />
        <Toggle path="general.features.publicGuide" label="Public user manual" hint="Publishes the CMS user guide (how-tos, FAQ, diagrams and the settings reference, without any of your data) at /user-manual. Off: only signed-in staff see it, under Admin → User manual." />
      </Panel>
      <Panel title="Maintenance mode" description="Public pages answer 503 (Service Unavailable) with Retry-After, so search engines keep your pages indexed. Admins and authors keep browsing; sign-in, admin and account pages stay available. Applies on every server within 10 seconds of publishing.">
        {maintenance.value && <Alert tone="info">Maintenance mode is on in this draft. Publishing will take the public site offline for readers.</Alert>}
        <Toggle path="general.maintenance.enabled" label="Enable maintenance mode" />
        <TextField path="general.maintenance.message" label="Message for readers" max={300} multiline rows={2} />
        <NumberField path="general.maintenance.retryAfterMinutes" label="Ask crawlers to retry after" min={5} max={1440} step={5} unit=" min" />
      </Panel>
    </>
  );
}

// --- Branding ----------------------------------------------------------------------------------------------------

export function BrandingPanel() {
  return (
    <>
      <Panel title="Logo" description="Without a logo image the site shows its monogram and name. SVG files shipped under /images and uploads both work.">
        <Toggle path="branding.showWordmark" label="Show the site name next to the logo" />
        <ImageField path="branding.logoLight" label="Logo (light theme)" focal={false} fit={false} />
        <ImageField path="branding.logoDark" label="Logo (dark theme, optional)" focal={false} fit={false} />
        <ImageField path="branding.logoMobile" label="Logo on phones (optional)" focal={false} fit={false} hint="A compact mark for narrow screens." />
      </Panel>
      <Panel title="Icons" description="Square PNG images: favicon at least 48 × 48 px, Apple touch icon 180 × 180 px.">
        <ImageField path="branding.favicon" label="Favicon" focal={false} fit={false} />
        <ImageField path="branding.appleIcon" label="Apple touch icon" focal={false} fit={false} />
      </Panel>
      <Panel title="Default share image" description="Used when a page has no image of its own (1200 × 630 px PNG or JPEG). Without one, a card with the site name and tagline is generated.">
        <ImageField path="branding.socialImage" label="Share image" fit={false} />
      </Panel>
    </>
  );
}

// --- Header ----------------------------------------------------------------------------------------------------------

export function HeaderPanel({ ctx }: { ctx: Ctx }) {
  const { draft, set } = useEditor();
  const background = getIn(draft, "header.background");
  const applyPreset = (key: keyof typeof HEADER_PRESETS) => {
    let next = draft as SiteConfig;
    next = { ...next, header: { ...next.header, ...HEADER_PRESETS[key].values, preset: key } };
    set("header", next.header);
  };
  return (
    <>
      <Panel title="Presets" description="Start from a coherent combination, then adjust below.">
        <div className="grid gap-2 sm:grid-cols-2">
          {(Object.keys(HEADER_PRESETS) as (keyof typeof HEADER_PRESETS)[]).map((k) => (
            <Button key={k} type="button" variant={getIn(draft, "header.preset") === k ? "primary" : "secondary"} onClick={() => applyPreset(k)} aria-pressed={getIn(draft, "header.preset") === k}>
              {HEADER_PRESETS[k].label}
            </Button>
          ))}
        </div>
      </Panel>
      <Panel title="Layout">
        <Grid>
          <Choice path="header.width" label="Width" options={opts({ contained: "Page width", full: "Full width" })} />
          <Choice path="header.height" label="Height" options={opts({ compact: "Compact", regular: "Regular", tall: "Tall" })} />
          <Choice path="header.navAlign" label="Navigation position" options={opts({ start: "After logo", center: "Centred", end: "Right" })} />
          <Choice path="header.logoSize" label="Logo size" options={opts({ sm: "Small", md: "Medium", lg: "Large" })} />
        </Grid>
        <Toggle path="header.sticky" label="Keep the header visible while scrolling" />
      </Panel>
      <Panel title="Background" description="Accent and image backgrounds switch the header text to a contrasting colour automatically.">
        <Choice path="header.background" label="Background" options={opts({ canvas: "Page", muted: "Tinted", accent: "Accent", image: "Image" })} />
        {background === "image" && <BannerField path="header.image" label="Header" showHeight={false} />}
      </Panel>
      <Panel title="Controls" description="The mobile menu and keyboard navigation always remain available.">
        <Toggle path="header.showSearch" label="Search" />
        <Toggle path="header.showThemeToggle" label="Light/dark switch" hint="Also controls the theme selector in the footer and mobile menu." />
        <Toggle path="header.showAccount" label="Account avatar and menu" hint="When hidden, readers can still sign in at /login; consider a menu link to it." />
        <Toggle path="header.showSocial" label="Social profile icons" hint="On wide screens only; profiles come from General." />
        <Toggle path="header.cta.show" label="Call-to-action button" />
        {(getIn(draft, "header.cta.show") as boolean) && (
          <Grid>
            <TextField path="header.cta.label" label="Button text" max={24} />
            <LinkField path="header.cta.href" label="Button link" />
          </Grid>
        )}
      </Panel>
      <Panel title="Announcement bar" description="A one-line notice above the header on every page.">
        <Toggle path="header.announcement.enabled" label="Show the announcement" />
        <TextField path="header.announcement.text" label="Text" max={200} />
        <Grid>
          <LinkField path="header.announcement.href" label="Link (optional)" />
          <Choice path="header.announcement.tone" label="Style" options={opts({ neutral: "Neutral", accent: "Accent", warning: "Warning" })} />
        </Grid>
        <Toggle path="header.announcement.dismissible" label="Readers can dismiss it" hint="Remembered in their browser until the text changes." />
      </Panel>
      <p className="text-sm text-fg-subtle">
        Menu items are edited under Navigation. {ctx.pages.length} site pages are available to link.
      </p>
    </>
  );
}

// --- Footer ------------------------------------------------------------------------------------------------------------

export function FooterPanel() {
  const { draft, set } = useEditor();
  const c = draft as SiteConfig;
  const columns = c.footer.columns;
  const setColumns = (next: SiteConfig["footer"]["columns"]) => set("footer.columns", next);
  return (
    <>
      <Panel title="Layout">
        <Grid>
          <Choice path="footer.preset" label="Preset" options={opts({ columns: "Columns", simple: "Simple", centered: "Centred" })} />
          <Choice path="footer.align" label="Alignment" options={opts({ start: "Left", center: "Centre" })} />
          <Choice path="footer.spacing" label="Spacing" options={opts({ compact: "Compact", regular: "Regular", spacious: "Spacious" })} />
          <Choice path="footer.background" label="Background" options={opts({ muted: "Tinted", canvas: "Page", inverted: "Inverted", image: "Image" })} />
        </Grid>
        {c.footer.background === "image" && <BannerField path="footer.image" label="Footer" showHeight={false} />}
      </Panel>
      <Panel
        title="Columns"
        description="Up to four link columns, each from a menu (edit menus under Navigation) or the list of topics. Hidden in the Simple preset."
        actions={
          columns.length < 4 && (
            <Button type="button" size="sm" variant="secondary" onClick={() => setColumns([...columns, { id: `col-${Date.now().toString(36)}`, title: "Links", source: "menu", menuId: c.navigation.menus[0]?.id ?? "" }])}>
              Add column
            </Button>
          )
        }
      >
        {columns.length === 0 && <p className="text-sm text-fg-subtle">No columns. The footer shows the site details and legal links only.</p>}
        <ol className="space-y-3">
          {columns.map((col, i) => (
            <li key={col.id} className="rounded-lg border border-line p-4">
              <Grid>
                <TextField path={`footer.columns.${i}.title`} label="Heading" max={40} />
                <Choice path={`footer.columns.${i}.source`} label="Links from" options={opts({ menu: "A menu", topics: "Topics" })} />
                {col.source === "menu" && <Choice path={`footer.columns.${i}.menuId`} label="Menu" options={c.navigation.menus.map((m) => ({ value: m.id, label: m.name }))} />}
              </Grid>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="ghost" disabled={i === 0} onClick={() => setColumns(move(columns, i, i - 1))}>
                  Move left
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={i === columns.length - 1} onClick={() => setColumns(move(columns, i, i + 1))}>
                  Move right
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setColumns(columns.filter((_, j) => j !== i))}>
                  Remove<span className="sr-only"> column {col.title}</span>
                </Button>
              </div>
            </li>
          ))}
        </ol>
      </Panel>
      <Panel title="Content">
        <Toggle path="footer.showLogo" label="Logo and site name" />
        <TextField path="footer.description" label="Description" max={300} multiline rows={2} hint="Empty uses the site description from General." />
        <Toggle path="footer.showSocial" label="Social profile links" />
        <Toggle path="footer.showRss" label="RSS feed link" />
        <Toggle path="footer.showContact" label="Contact email and location" hint="From General → Contact." />
        <Toggle path="footer.showSitemap" label="Sitemap link" hint="A “Sitemap” link next to the policy links, to the readers' sitemap at /sitemap (every page, topic and article). The page is there either way; while linked it is also listed in sitemap.xml." />
        <TextField path="footer.copyright" label="Copyright line" max={160} hint="{year} becomes the current year and {site} the site name." />
        <p className="text-sm text-fg-subtle">Policy links and “Privacy choices” (cookie consent) are always shown: they are required.</p>
      </Panel>
    </>
  );
}

export function move<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

// --- Typography & colours ---------------------------------------------------------------------------------------

const PALETTE_FIELDS: { key: keyof SiteConfig["theme"]["light"]; label: string; check?: boolean }[] = [
  { key: "canvas", label: "Page background" },
  { key: "surface", label: "Cards" },
  { key: "text", label: "Text", check: true },
  { key: "muted", label: "Secondary text", check: true },
  { key: "subtle", label: "Meta text (dates, captions)", check: true },
  { key: "border", label: "Borders" },
  { key: "accent", label: "Accent (buttons, highlights)" },
  { key: "link", label: "Links", check: true },
];

function Palette({ mode }: { mode: "light" | "dark" }) {
  const { draft } = useEditor();
  const canvas = getIn(draft, `theme.${mode}.canvas`) as string;
  return (
    <Grid>
      {PALETTE_FIELDS.map((f) => (
        <ColorField key={f.key} path={`theme.${mode}.${f.key}`} label={f.label} against={f.check ? canvas : undefined} />
      ))}
    </Grid>
  );
}

export function ThemePanel() {
  const { draft, set } = useEditor();
  const applyPreset = (key: string) => {
    const preset = THEME_PRESETS[key]!;
    set("theme", { ...(draft as SiteConfig).theme, ...structuredClone(preset.theme) });
  };
  const fontOptions = opts(BODY_FONTS);
  return (
    <>
      <Panel
        title="Presets"
        description="Professionally balanced starting points. Applying one replaces typography and colours (not your header, footer or content)."
        actions={
          <Button type="button" variant="ghost" size="sm" onClick={() => set("theme", defaultConfig().theme)}>
            Restore default theme
          </Button>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          {Object.entries(THEME_PRESETS).map(([key, p]) => (
            <button key={key} type="button" onClick={() => applyPreset(key)} className="rounded-lg border border-line p-4 text-left transition-colors hover:border-line-strong hover:bg-surface-muted">
              <span className="flex gap-1.5" aria-hidden="true">
                {[p.theme.light?.canvas, p.theme.light?.text, p.theme.light?.accent, p.theme.dark?.canvas, p.theme.dark?.accent].map((c, i) => (
                  <span key={i} className="h-5 w-5 rounded-full border border-line" style={{ background: c ?? "transparent" }} />
                ))}
              </span>
              <span className="mt-3 block text-sm font-semibold text-fg">{p.label}</span>
              <span className="mt-0.5 block text-sm text-fg-muted">{p.description}</span>
            </button>
          ))}
        </div>
      </Panel>
      <Panel title="Typography" description="Fonts are self-hosted; only the faces you use are downloaded by readers. The system fonts download nothing and are the lightest choice.">
        <Grid>
          <Choice path="theme.fonts.body" label="Body font" options={fontOptions} />
          <Choice path="theme.fonts.heading" label="Heading font" options={fontOptions} />
          <Choice path="theme.fonts.code" label="Code font" options={opts(CODE_FONTS)} />
          <Choice path="theme.headingWeight" label="Heading weight" options={opts<number>([[600, "Semibold"], [700, "Bold"], [800, "Extra bold"]])} />
          <Choice path="theme.textScale" label="Text size" options={opts<number>([[100, "Default"], [106, "Larger"], [112, "Largest"]])} hint="Scales all text; form inputs never go below 16 px." />
          <NumberField path="theme.bodyLineHeight" label="Article line height" min={1.5} max={1.9} step={0.05} />
        </Grid>
      </Panel>
      <Panel title="Light theme colours" description="Text colours need 4.5:1 contrast on the page background to publish.">
        <Palette mode="light" />
      </Panel>
      <Panel title="Dark theme colours">
        <Palette mode="dark" />
      </Panel>
      <Panel title="Layout and shape">
        <Grid>
          <NumberField path="theme.contentWidth" label="Page width" min={64} max={88} unit=" rem" />
          <NumberField path="theme.readingWidth" label="Article reading width" min={36} max={50} unit=" rem" hint="About 70 characters per line at 43 rem." />
          <Choice path="theme.density" label="Spacing between sections" options={opts({ compact: "Compact", comfortable: "Comfortable", spacious: "Spacious" })} />
          <Choice path="theme.radius" label="Corner radius" options={opts({ none: "None", small: "Small", medium: "Medium", large: "Large" })} />
          <Choice path="theme.buttonShape" label="Buttons and inputs" options={opts({ rounded: "Rounded", pill: "Pill", square: "Square" })} />
          <Choice path="theme.defaultMode" label="Default theme for new visitors" options={opts({ system: "Follow device", light: "Light", dark: "Dark" })} hint="Readers can still switch if the switch is shown." />
        </Grid>
      </Panel>
    </>
  );
}

// --- Blog & articles -------------------------------------------------------------------------------------------

export function BlogPanel() {
  return (
    <>
      <Panel title="Listings" description="Articles, News, Projects, topic, tag and author pages, and article lists on the homepage.">
        <Grid>
          <Choice path="blog.listing.layout" label="Layout" options={opts({ grid: "Grid", list: "List" })} />
          <Choice path="blog.listing.columns" label="Cards per row (wide screens)" options={opts<number>([[2, "2"], [3, "3"]])} />
          <NumberField path="blog.listing.pageSize" label="Articles per page" min={6} max={24} />
          <NumberField path="blog.listing.excerptLines" label="Excerpt lines (0 hides it)" min={0} max={4} />
          <Choice path="blog.listing.coverAspect" label="Cover image shape" options={opts({ "16/9": "16:9", "3/2": "3:2", "4/3": "4:3", "1/1": "Square", none: "No cover" })} />
        </Grid>
        <Toggle path="blog.listing.showCategory" label="Topic" />
        <Toggle path="blog.listing.showType" label="Article type (News, Tutorial…)" />
        <Toggle path="blog.listing.showDate" label="Date" />
        <Toggle path="blog.listing.showReadingTime" label="Reading time" />
        <p className="text-sm text-fg-subtle">Sponsored and preview labels always show; they are disclosures.</p>
      </Panel>
      <Panel title="Pinned posts" description="Posts an admin pins in the post editor come first on the homepage lists and on their section and topic pages, most recently pinned first. Feeds and sitemaps keep date order.">
        <OptionalNumberField path="blog.listing.maxPinned" label="Pinned posts at the top (at most)" placeholder="No limit" hint="Empty: every pinned post comes first. Pinned posts past this number are listed by date; 0 lists everything by date." />
        <Toggle path="blog.listing.showPinnedLabel" label="“Pinned” label on cards" hint="On the cards of the pinned posts listed first." />
      </Panel>
      <Panel title="Article pages" description="Hidden elements stay in the page's structured data, so search results keep author and dates.">
        <Grid>
          <Choice path="blog.article.width" label="Reading width" options={opts({ narrow: "Narrow", default: "Default", wide: "Wide" })} />
          <Choice path="blog.article.bodySize" label="Body text size (desktop)" options={opts<number>([[16, "16 px"], [17, "17 px"], [18, "18 px"], [19, "19 px"]])} />
        </Grid>
        <Toggle path="blog.article.showBreadcrumbs" label="Breadcrumbs" />
        <Toggle path="blog.article.showAuthor" label="Author in the byline" />
        <Toggle path="blog.article.showUpdated" label="“Updated” date" />
        <Toggle path="blog.article.showReadingTime" label="Reading time" />
        <Toggle path="blog.article.showAuthorCard" label="Author card after the article" />
      </Panel>
      <Panel title="Table of contents">
        <Toggle path="blog.article.toc.enabled" label="Show a table of contents" />
        <Grid>
          <NumberField path="blog.article.toc.minHeadings" label="Only for articles with at least" min={2} max={8} unit=" headings" />
          <Choice path="blog.article.sidebar" label="On wide screens" options={opts({ toc: "In the right margin", none: "Above the article" })} />
        </Grid>
      </Panel>
      <Panel title="Related articles and sharing">
        <Toggle path="blog.article.related.enabled" label="Related reading" />
        <NumberField path="blog.article.related.count" label="How many" min={1} max={6} />
        <Toggle path="blog.article.share.enabled" label="Share links" hint="Plain links to each network's share page: no third-party scripts." />
        <ShareNetworks />
      </Panel>
    </>
  );
}

function ShareNetworks() {
  const f = useField<("x" | "linkedin" | "email" | "copy")[]>("blog.article.share.networks");
  const all = [
    ["x", "X"],
    ["linkedin", "LinkedIn"],
    ["email", "Email"],
    ["copy", "Copy link"],
  ] as const;
  return (
    <fieldset>
      <legend className="text-sm font-medium text-fg">Networks</legend>
      <div className="mt-2 flex flex-wrap gap-4">
        {all.map(([key, label]) => (
          <label key={key} className="flex items-center gap-2 text-sm text-fg">
            <input type="checkbox" checked={f.value.includes(key)} onChange={(e) => f.set(e.target.checked ? all.map(([k]) => k).filter((k) => k === key || f.value.includes(k)) : f.value.filter((k) => k !== key))} />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

// --- Media -------------------------------------------------------------------------------------------------------

export function MediaPanel({ ctx }: { ctx: Ctx }) {
  return (
    <>
      <Panel title="Images in articles">
        <Grid>
          <Choice path="media.imageRadius" label="Image corners" options={opts({ none: "Square", small: "Small", medium: "Medium" })} />
          <Choice path="media.captionAlign" label="Captions" options={opts({ center: "Centred", start: "Left" })} />
          <Choice path="media.galleryColumns" label="Gallery columns" options={opts<number>([[2, "2"], [3, "3"], [4, "4"]])} />
        </Grid>
      </Panel>
      <Panel title="Library and storage">
        <StatusRow ok={ctx.status.storage} label="Cloudflare R2 storage" detail={ctx.status.storage ? "Uploads are enabled." : "Uploads are disabled until storage is configured."} />
        <p className="text-sm text-fg-muted">
          Upload, search and edit alt text in the{" "}
          <Link href="/admin/media" className="link">
            Media library
          </Link>
          ; storage credentials are managed in{" "}
          <Link href="/admin/settings/integrations?section=media-storage" className="link">
            Storage
          </Link>
          . Images chosen here are served in responsive AVIF/WebP sizes and count as “in use” in the library.
        </p>
      </Panel>
    </>
  );
}

// --- SEO & integrations -----------------------------------------------------------------------------------------

export function StatusRow({ ok, label, detail }: { ok: boolean; label: string; detail: string }) {
  return (
    <div className="flex items-start gap-3 border-b border-line pb-3 last:border-0 last:pb-0">
      <span className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${ok ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200" : "bg-surface-sunken text-fg-subtle"}`}>
        {ok ? <CheckIcon className="h-3 w-3" /> : <AlertIcon className="h-3 w-3" />}
      </span>
      <div className="min-w-0">
        <p className="text-sm font-medium text-fg">{label}</p>
        <p className="text-sm text-fg-muted">{detail}</p>
      </div>
    </div>
  );
}

export function SeoPanel({ ctx }: { ctx: Ctx }) {
  const { draft } = useEditor();
  const c = draft as SiteConfig;
  const s = ctx.status;
  return (
    <>
      <Panel title="Titles and descriptions">
        <Grid>
          <TextField path="seo.homeTitle" label="Homepage title" max={70} />
          <Choice path="seo.titleSeparator" label="Title separator" options={opts({ "|": "|", "·": "·", "—": "—", "-": "-" })} />
        </Grid>
        <div className="rounded-lg border border-line p-4" aria-label="Search result preview">
          <p className="text-xs text-fg-subtle">Search result preview (article)</p>
          <p className="mt-1 truncate text-lg text-accent-text">{articlePreviewTitle(c)}</p>
          <p className="line-clamp-2 text-sm text-fg-muted">{c.general?.description}</p>
        </div>
        <p className="text-sm text-fg-subtle">The default description is set in General; the default share image in Branding.</p>
      </Panel>
      <TitleTemplatesPanel ctx={ctx} />
      <Panel title="Integrations (status)" description="These are configured outside the database, in Kubernetes Secrets and the public ConfigMap, so no key is stored or shown here.">
        <StatusRow ok={s.googleVerification > 0} label="Google Search Console verification" detail={s.googleVerification ? `${s.googleVerification} token(s) configured.` : "Not configured (DNS verification needs nothing here)."} />
        <StatusRow ok={s.bingVerification > 0} label="Bing Webmaster Tools verification" detail={s.bingVerification ? `${s.bingVerification} token(s) configured.` : "Not configured."} />
        <StatusRow ok={s.ga4} label="Google Analytics 4" detail={s.ga4 ? (s.ga4Active ? "Active in production, with Consent Mode." : "Configured; loads in production only.") : "Not configured."} />
        <StatusRow ok={!!s.adsense} label="Google AdSense" detail={s.adsense ? `${s.adsense.slots} ad slot(s)${s.adsense.test ? ", test mode" : ""}.` : "Not configured."} />
        <StatusRow ok={s.adsTxt} label="ads.txt" detail={s.adsTxt ? "Served at /ads.txt." : "Not configured (/ads.txt returns 404)."} />
        <StatusRow ok label="Consent default" detail={s.consentDefault === "strict" ? "Denied everywhere until the visitor consents." : "Denied in the EEA, UK and Switzerland until consent."} />
        <StatusRow ok={s.indexNow} label="IndexNow" detail={s.indexNow ? "On; submissions in production." : "Off. Turn it on in Admin → Integrations."} />
        <p className="text-sm text-fg-muted">
          To change these, run <code className="rounded bg-surface-sunken px-1 font-mono text-xs">scripts/set-public-config.sh</code> (see docs/SEO_ANALYTICS_ADS.md). Scripts and tracking codes cannot be pasted here by design.
        </p>
      </Panel>
      <Panel title="Other services (status)">
        <StatusRow ok={s.turnstile} label="Cloudflare Turnstile" detail={s.turnstile ? "Configured (sign-in and contact form)." : "Not configured: email sign-in and forms are unavailable."} />
        <StatusRow ok={s.mail} label="Email" detail={s.mail ? "Configured." : "Not configured: password resets are not sent."} />
        <StatusRow ok={s.oauth.length > 0} label="Social sign-in" detail={s.oauth.length ? `Enabled: ${s.oauth.join(", ")}.` : "No provider configured (docs/AUTH.md)."} />
        <StatusRow ok={s.images} label="Image generation (LiteLLM)" detail={s.images ? "Configured." : "Not configured."} />
      </Panel>
    </>
  );
}

/** The article line of the Titles and descriptions preview, through the Articles template when one is set. */
function articlePreviewTitle(c: SiteConfig): string {
  const v = { title: "Deploying a Next.js site to Kubernetes", site: c.general?.siteName ?? "", sep: c.seo?.titleSeparator ?? "|", year: yearIn(c.general?.timezone ?? "UTC") };
  return displayTitle(resolveTitle(c.seo?.templates?.blog?.title ?? "", v), v);
}

const TEMPLATE_EXAMPLES: Record<TemplateType, string> = {
  blog: "{title} {sep} {category} {sep} {site}",
  news: "{title} {sep} {category} news {sep} {site}",
  projects: "{title} {sep} Projects {sep} {site}",
  pages: "{title} {sep} {site}",
  category: "{category} articles {sep} {page} {sep} {site}",
  tag: "{title} {sep} {page} {sep} {site}",
  author: "{author} {sep} {page} {sep} {site}",
  search: "Search {sep} {site}",
};
const varList = (type: TemplateType, field: "title" | "description") => variablesFor(type, field).map((v) => `{${v}}`).join(" ");

/** Title and meta description templates per page type (D-126), each with a live search-result preview. */
export function TitleTemplatesPanel({ ctx }: { ctx: Ctx }) {
  return (
    <Panel
      title="Title and description templates"
      description="Optional, per type of page. Empty uses the page's own title with the separator and site name, and its own description, as now. A post's or page's own SEO title and meta description always win over a template."
    >
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        {TEMPLATE_VARIABLES.map((v) => (
          <div key={v} className="contents">
            <dt className="font-mono text-fg">{`{${v}}`}</dt>
            <dd className="text-fg-muted">{VARIABLE_HELP[v]}{v === "description" ? " (descriptions only)" : ""}</dd>
          </div>
        ))}
      </dl>
      <p className="text-sm text-fg-subtle">
        A part whose variables are empty (no topic, the first page) is left out with its separator. {"{site}"} is left out when the title would pass 60 characters. Page 2 onwards always gets its own title: without {"{page}"}, “(page 2)” follows the title.
      </p>
      <div className="space-y-3">
        {TEMPLATE_TYPES.map((type) => (
          <TemplateRow key={type} type={type} sample={ctx.titleSamples[type]} />
        ))}
      </div>
    </Panel>
  );
}

function TemplateRow({ type, sample }: { type: TemplateType; sample: TemplateSample }) {
  const { draft, issues } = useEditor();
  const c = draft as SiteConfig;
  const t = c.seo?.templates?.[type] ?? { title: "", description: "" };
  const failing = issues.some((i) => i.path.startsWith(`seo.templates.${type}.`));
  const values = { ...sample, site: c.general?.siteName ?? "", sep: c.seo?.titleSeparator ?? "|", year: yearIn(c.general?.timezone ?? "UTC") };
  const title = displayTitle(resolveTitle(t.title, values), values);
  const page2 = PAGED_TYPES.includes(type) ? displayTitle(resolveTitle(t.title, { ...values, page: 2 }), values) : null;
  const status = failing ? "Needs attention" : t.title.trim() ? t.title : t.description.trim() ? "Description template" : "Default";
  return (
    // Not controlled: the owner opens and closes each type; an error is flagged in the summary instead.
    <details className="rounded-lg border border-line">
      <summary className="flex cursor-pointer flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-4 py-3 text-sm">
        <span className="font-medium text-fg">{TEMPLATE_TYPE_LABELS[type]}</span>
        <span className={`min-w-0 truncate ${failing ? "text-red-700 dark:text-red-300" : t.title.trim() ? "font-mono text-xs text-fg-muted" : "text-fg-subtle"}`}>{status}</span>
      </summary>
      <div className="space-y-4 border-t border-line px-4 py-4">
        <TextField path={`seo.templates.${type}.title`} label="Title template" max={TITLE_TEMPLATE_MAX} mono placeholder={`e.g. ${TEMPLATE_EXAMPLES[type]}`} hint={`Variables: ${varList(type, "title")}`} />
        <TextField path={`seo.templates.${type}.description`} label="Meta description template" max={DESCRIPTION_TEMPLATE_MAX} multiline rows={2} mono placeholder="e.g. {description}" hint={`Variables: ${varList(type, "description")}`} />
        <SearchPreview url={sample.url} title={title} description={resolveDescription(t.description, values)} absolute />
        {page2 && (
          <p className="text-sm text-fg-muted">
            Page 2: <span className="text-fg">{page2}</span>
          </p>
        )}
      </div>
    </details>
  );
}

// --- Advanced ---------------------------------------------------------------------------------------------------

export function AdvancedPanel() {
  const css = useField<string>("advanced.customCss.css");
  const enabled = useField<boolean>("advanced.customCss.enabled");
  const problems = enabled.value ? checkCustomCss(css.value ?? "") : [];
  return (
    <Panel
      title="Custom CSS"
      description="A restricted escape hatch for small styling fixes. Styling rules only: no @import, url(), scripts, escapes or fixed overlays. Preview before publishing; prefer the controls in the other sections."
    >
      <Toggle path="advanced.customCss.enabled" label="Apply custom CSS" />
      <TextField path="advanced.customCss.css" label="CSS" multiline rows={10} mono max={10000} placeholder=".prose h2 { letter-spacing: -0.01em; }" />
      {enabled.value &&
        (problems.length === 0 ? (
          <Alert tone="success">No problems found.</Alert>
        ) : (
          <Alert>
            <ul className="list-disc pl-5">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </Alert>
        ))}
    </Panel>
  );
}

// --- Hire me -----------------------------------------------------------------------------------------------------

const OFFER_LABELS: Record<(typeof HIRE_OFFERS)[number], string> = { consulting: "Consulting", freelance: "Freelance projects", speaking: "Speaking and workshops", mentoring: "Mentoring" };

export function HireMePanel() {
  return (
    <>
      <Panel title="Page and availability" description={<>The public page is <Link href="/hire-me" className="underline">/hire-me</Link>. Résumé facts (experience, skills, certification) are in the site&apos;s <code>config/hire-me-profile.json</code>.</>}>
        <Toggle path="hireMe.enabled" label="Show the Hire me page" hint="Off: /hire-me is not found and every call to action is hidden. Add the page to a menu in Navigation." />
        <Choice path="hireMe.availability" label="Availability" options={opts({ available: "Available for new work", limited: "Limited availability", unavailable: "Not taking new work" })}
          hint="“Not taking new work” keeps the page but hides booking buttons and the article call to action." />
        <TextField path="hireMe.availabilityNote" label="Availability note" max={160} placeholder="Taking on consulting and freelance work, remote or in Singapore." />
        <TextField path="hireMe.headline" label="Headline" max={120} />
        <TextField path="hireMe.intro" label="Introduction" max={600} multiline rows={4} />
        <TextField path="hireMe.responseTime" label="Reply time (shown under the form)" max={80} />
      </Panel>
      <Panel title="Booking and pricing" description="Prices of 0 show as “On request”. Booking links open in a new tab; no booking widget or script is loaded.">
        <Grid>
          <Choice path="hireMe.currency" label="Currency" options={opts(Object.fromEntries(HIRE_CURRENCIES.map((c) => [c, c])))} />
          <TextField path="hireMe.bookingUrl" label="Intro call booking link" placeholder="https://cal.com/your-name/intro" type="url"
            hint="Your Cal.com (or other https) booking page. Used by “Book an intro call” and by offers without their own link." />
        </Grid>
        <Toggle path="hireMe.embedBooking" label="Open Cal.com links in a pop-up on the page"
          hint="Cal.com's scheduler loads only when a visitor clicks Book; other links (and blocked scripts) open in a new tab." />
        <TextField path="hireMe.calOrigin" label="Self-hosted Cal.com address (optional)" placeholder="https://cal.example.com" type="url"
          hint="Only if you run Cal.com yourself. Leave empty for cal.com. Bookings reach Admin → Bookings through a webhook: see Bookings → Cal.com bookings." />
      </Panel>
      <Panel
        title="Paid calls (Razorpay)"
        description={<>Visitors choose a call length, pay minutes × your rate, then book a time. Visitors in India pay in INR; everyone else pays in USD. Needs the keys in <Link href="/admin/payments#razorpay" className="underline">Payments → Razorpay payments</Link>; payments appear in <Link href="/admin/payments" className="underline">Payments</Link>.</>}
      >
        <Toggle path="hireMe.paidCall.enabled" label="Offer paid calls" hint="Shown only while the page is on, you are taking work, both rates are set and the Razorpay keys are saved." />
        <TextField path="hireMe.paidCall.title" label="Title" max={60} />
        <TextField path="hireMe.paidCall.summary" label="Summary" max={280} multiline rows={3} />
        <Grid>
          <AmountField path="hireMe.paidCall.ratePerMinuteInr" label="Price per minute in India (INR)" prefix="₹" max={100_000} hint="e.g. 50 → a 30-minute call costs ₹1,500." />
          <AmountField path="hireMe.paidCall.ratePerMinuteUsd" label="Price per minute elsewhere (USD)" prefix="$" max={100_000} hint="e.g. 1.5 → a 30-minute call costs $45." />
        </Grid>
        <Grid>
          <NumberField path="hireMe.paidCall.minMinutes" label="Shortest call" min={5} max={480} step={5} unit=" min" />
          <NumberField path="hireMe.paidCall.maxMinutes" label="Longest call" min={5} max={480} step={5} unit=" min" />
        </Grid>
        <NumberField path="hireMe.paidCall.stepMinutes" label="Lengths offered in steps of" min={5} max={120} step={5} unit=" min" />
        <TextField path="hireMe.paidCall.bookingUrl" label="Booking link after payment (optional)" placeholder="https://cal.com/your-name/paid-call" type="url"
          hint="Empty: the intro call link. For Cal.com, give the event type several lengths (matching the ones above): the paid length, name and email are filled in." />
      </Panel>
      {HIRE_OFFERS.map((k) => (
        <Panel key={k} title={OFFER_LABELS[k]}>
          <Toggle path={`hireMe.offers.${k}.enabled`} label="Offer this" />
          <TextField path={`hireMe.offers.${k}.title`} label="Title" max={60} />
          <TextField path={`hireMe.offers.${k}.summary`} label="Summary" max={280} multiline rows={3} />
          <Grid>
            <NumberField path={`hireMe.offers.${k}.price`} label="Price from (0 = on request)" min={0} max={1_000_000} />
            <Choice path={`hireMe.offers.${k}.unit`} label="Per" options={opts(Object.fromEntries(HIRE_UNITS.map((u) => [u, u])))} />
          </Grid>
          <TextField path={`hireMe.offers.${k}.bookingUrl`} label="Booking link for this offer (optional)" placeholder="https://cal.com/your-name/consulting" type="url" />
        </Panel>
      ))}
      <Panel title="Call to action in articles" description="A short box at the end of articles in the categories you list, linking to /hire-me. Hidden while you are not taking new work.">
        <Toggle path="hireMe.articleCta.enabled" label="Show it" />
        <TextField path="hireMe.articleCta.text" label="Text" max={200} multiline rows={2} />
        <TextField path="hireMe.articleCta.categories" label="Hire me box: show on these categories" max={500} placeholder="aws-cloud, kubernetes, devops-sre"
          hint="Category slugs, separated by commas (as in /category/<slug>). Empty: the box shows on no article." />
      </Panel>
    </>
  );
}
