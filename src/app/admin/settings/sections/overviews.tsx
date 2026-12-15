import { eq, sql } from "drizzle-orm";
import Link from "@/components/admin/AdminLink";
import type { ReactNode } from "react";
import { SectionHeading } from "@/components/admin/SettingsParts";
import { Card } from "@/components/admin/ui";
import { NotificationRecipientsForm } from "@/components/seo/NotificationRecipientsForm";
import { buttonClass } from "@/components/ui/form";
import { allowedTypes, collectionLabels, collections, contentTypes } from "@/config/taxonomy";
import { getDb, schema } from "@/db";
import { getCategories } from "@/lib/categories";
import { socialSummary } from "@/lib/integrations";
import { emailSummary, providerLabels } from "@/lib/mail";
import { effectiveEnv } from "@/lib/runtime-settings";
import { TEMPLATE_TYPE_LABELS, TEMPLATE_TYPES } from "@/lib/seo/title-templates";
import { getSeoSettings } from "@/lib/seo-intel/settings";
import { settingsHref } from "@/lib/settings-areas";
import { getPublishedConfig } from "@/lib/site-config/store";

/**
 * Sections that bring together what is decided elsewhere (D-154): the values in the Appearance draft (comments, title
 * templates, reader sign-up: edited with a preview, then published), what is fixed in code (post defaults), the records
 * pages (categories, tags, users, history) and the connections in Integrations. Each shows the values in effect, read
 * only, and links to the one place each is changed; none of them is a second form for a setting. The one exception is
 * Sender & notifications, which is itself the one home of who receives the editorial emails (MOVED_FIELDS).
 */

const APPEARANCE = (section: string) => `/admin/appearance?section=${section}`;
const onOff = (v: boolean) => (v ? "On" : "Off");

export function Rows({ children }: { children: ReactNode }) {
  return <dl className="mt-2 divide-y divide-line">{children}</dl>;
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 py-2.5 sm:grid-cols-[13rem_minmax(0,1fr)] sm:gap-4">
      <dt className="text-sm font-medium text-fg">{label}</dt>
      <dd className="min-w-0 text-sm text-fg-muted [overflow-wrap:anywhere]">{children || <span className="text-fg-subtle">Not set</span>}</dd>
    </div>
  );
}

const EditIn = ({ href, children }: { href: string; children: ReactNode }) => (
  <Link href={href} className={buttonClass("secondary", "sm")}>
    {children}
  </Link>
);

// --- Content & publishing -----------------------------------------------------------------------------------------

/** Editorial → Editorial Settings → Content Types → Content types & defaults. */
export async function ContentStructureSection() {
  const categories = await getCategories().catch(() => []);
  return (
    <section aria-labelledby="content-structure-title" className="space-y-4">
      <SectionHeading
        id="content-structure-title"
        title="Content types & defaults"
        description="The kinds of content the site publishes and what a new post starts with. Content types and collections are part of the site's code; categories and tags are records with their own pages."
      />
      <Card>
        <h3 className="font-semibold text-fg">Collections and content types</h3>
        <Rows>
          {collections.map((c) => (
            <Row key={c} label={collectionLabels[c]}>
              {allowedTypes[c].map((t) => contentTypes[t]).join(", ")}
            </Row>
          ))}
        </Rows>
      </Card>
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-fg">Categories and tags</h3>
          <div className="flex flex-wrap gap-2">
            <EditIn href="/admin/categories">Manage categories</EditIn>
            <EditIn href="/admin/tags">Manage tags</EditIn>
          </div>
        </div>
        <Rows>
          <Row label="Categories">{categories.length ? `${categories.length}: ${categories.map((c) => c.label).join(", ")}` : ""}</Row>
          <Row label="Tags">Added on each post in the editor; renamed, merged and deleted on the Tags page.</Row>
        </Rows>
      </Card>
      <Card>
        <h3 className="font-semibold text-fg">A new post starts as</h3>
        <p className="mt-1 text-sm text-fg-muted">These are fixed in the site&apos;s code (there is no setting for them yet); each can be changed on the post in the editor.</p>
        <Rows>
          <Row label="Status">Draft</Row>
          <Row label="Author">The person who creates it</Row>
          <Row label="Collection and type">
            {collectionLabels.blog}, {contentTypes.tutorial}
          </Row>
          <Row label="Category">The first category ({categories[0]?.label ?? "none yet"})</Row>
          <Row label="Address (slug)">Set on the post in the editor</Row>
          <Row label="Canonical URL">The post&apos;s own address, unless the post names another</Row>
          <Row label="Who may publish">Admins (every post) and authors (their own posts)</Row>
        </Rows>
      </Card>
    </section>
  );
}

/** Editorial → Editorial Settings → Publishing → Comments → Comments & moderation (Appearance → General holds them, published with the design). */
export async function CommentsSection() {
  const g = (await getPublishedConfig()).config.general;
  return (
    <section aria-labelledby="comments-settings-title" className="space-y-4">
      <SectionHeading
        id="comments-settings-title"
        title="Comments & moderation"
        description="As readers see them now. They are part of the site's design: edited in Appearance → General with a live preview, and live once published. Each post can also lock or close its own discussion."
        aside={<EditIn href={APPEARANCE("general")}>Edit in Appearance</EditIn>}
      />
      <Card>
        <Rows>
          <Row label="Comments">{onOff(g.features.comments)}</Row>
          <Row label="New reader comments">{g.discussion.requireApproval ? "Wait for a moderator" : "Appear at once"} (authors&apos; and admins&apos; never wait)</Row>
          <Row label="Edit window">{g.discussion.editWindowMinutes === 0 ? "No limit" : `${g.discussion.editWindowMinutes} minutes`}</Row>
        </Rows>
      </Card>
      <p className="text-sm text-fg-muted">
        The comments waiting for review are in <Link className="link" href="/admin/comments">Comments</Link>.
      </p>
    </section>
  );
}

/** Editorial → Editorial Settings → Publishing → Publishing → Titles & meta templates (Appearance → SEO & integrations holds them). */
export async function TitleTemplatesSection() {
  const seo = (await getPublishedConfig()).config.seo;
  return (
    <section aria-labelledby="title-templates-title" className="space-y-4">
      <SectionHeading
        id="title-templates-title"
        title="Titles & meta templates"
        description="How each kind of page builds its title and meta description, as published. Edited in Appearance → SEO & integrations with a preview; an empty template uses the page's own title and description."
        aside={<EditIn href={APPEARANCE("seo")}>Edit in Appearance</EditIn>}
      />
      <Card>
        <Rows>
          <Row label="Home page title">{seo.homeTitle}</Row>
          <Row label="Separator">
            <code>{seo.titleSeparator}</code>
          </Row>
          {TEMPLATE_TYPES.map((t) => (
            <Row key={t} label={TEMPLATE_TYPE_LABELS[t]}>
              {seo.templates[t].title || seo.templates[t].description ? (
                <>
                  <span className="block">
                    Title: <code className="[overflow-wrap:anywhere]">{seo.templates[t].title || "(the page's title)"}</code>
                  </span>
                  <span className="block">
                    Description: <code className="[overflow-wrap:anywhere]">{seo.templates[t].description || "(the page's description)"}</code>
                  </span>
                </>
              ) : (
                <span className="text-fg-subtle">No template: the page&apos;s own title and description</span>
              )}
            </Row>
          ))}
        </Rows>
      </Card>
    </section>
  );
}

// --- Editorial calendar -------------------------------------------------------------------------------------------

const HISTORY: { href: string; label: string; description: string }[] = [
  { href: "/admin/calendar", label: "Editorial calendar", description: "Planned, scheduled and published items, with each item's state." },
  { href: "/admin/crewai/runs", label: "Flow runs", description: "Every crew and flow run with its log: topic discovery, planning, drafting, image generation and publishing." },
  { href: "/admin/sync?jobType=editorial_discovery", label: "Topic discovery runs", description: "Each discovery run: what was read, how many topics it found, and errors." },
  { href: "/admin/review?vshow=articles", label: "Drafts for review", description: "Generated drafts waiting for a person, and those that failed to generate." },
  { href: "/admin/media/generate/history", label: "Image and video jobs", description: "Every generated featured image, in-article image, infographic and video, with its stages." },
  { href: "/admin/crewai/schedules", label: "Flow schedules", description: "When each flow runs next and how its last runs went." },
  { href: "/admin/reports", label: "Reports", description: "The SEO-AI reports and the emails sent with them." },
  { href: "/admin/audit", label: "Audit log", description: "Who did what: publishing, scheduling, pausing and settings changes." },
];

/** Editorial → Editorial Settings → General → History: where each part of the workflow keeps its history (records pages). */
export function EditorialHistorySection() {
  return (
    <section aria-labelledby="editorial-history-title" className="space-y-4">
      <SectionHeading id="editorial-history-title" title="History" description="The editorial workflow keeps its history on these pages. How long run logs are kept is in AI & SEO → Run history." />
      <ul className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
        {HISTORY.map((h) => (
          <li key={h.href} className="min-w-0">
            <Link href={h.href} className="block h-full rounded-xl border border-line bg-surface p-4 shadow-sm transition-colors hover:border-line-strong hover:bg-surface-muted">
              <span className="font-medium text-fg">{h.label}</span>
              <span className="mt-1 block text-sm text-fg-muted">{h.description}</span>
            </Link>
          </li>
        ))}
      </ul>
      <p className="text-sm text-fg-muted">
        <Link className="link" href={settingsHref("runs")}>
          Run history settings
        </Link>
      </p>
    </section>
  );
}

// --- Users & access -----------------------------------------------------------------------------------------------

/** Settings → Users & access → Sign-in & registration. */
export async function SignInSection() {
  const [social, env, published] = await Promise.all([socialSummary(), effectiveEnv(), getPublishedConfig()]);
  const g = published.config.general;
  const providerText = (p: "google" | "github") => {
    const s = social.find((x) => x.provider === p);
    if (!s || s.source === "none") return "Not connected";
    return s.enabled ? "On" : "Connected, switched off";
  };
  const turnstile = Boolean(env.TURNSTILE_SITE_KEY?.trim() && env.TURNSTILE_SECRET_KEY?.trim());
  return (
    <section aria-labelledby="sign-in-title" className="space-y-4">
      <SectionHeading
        id="sign-in-title"
        title="Sign-in & registration"
        description="How people sign in and whether readers can create accounts. Sign-in providers and human verification are connections, set up in Integrations; reader sign-up is part of the site's design (Appearance → General)."
      />
      <Card>
        <h3 className="font-semibold text-fg">Sign-in methods</h3>
        <Rows>
          <Row label="Email and password">On; new addresses are verified by email while email delivery works</Row>
          <Row label="Google">
            {providerText("google")} · <Link className="link" href={settingsHref("social")}>Integrations → Google &amp; GitHub sign-in</Link>
          </Row>
          <Row label="GitHub">{providerText("github")}</Row>
          <Row label="Human verification">
            {turnstile ? "Cloudflare Turnstile on sign-in, sign-up and the contact form" : "Off: no Turnstile keys"} · <Link className="link" href={settingsHref("turnstile")}>Integrations → Cloudflare Turnstile</Link>
          </Row>
        </Rows>
      </Card>
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-fg">Registration</h3>
          <EditIn href={APPEARANCE("general")}>Edit in Appearance</EditIn>
        </div>
        <Rows>
          <Row label="Reader sign-up">{onOff(g.features.registration)}</Row>
        </Rows>
      </Card>
      <Card>
        <h3 className="font-semibold text-fg">Users, roles and API keys</h3>
        <p className="mt-1 text-sm text-fg-muted">People and keys are records, managed on their own pages: add people, change their role, block or delete them, invite demo users, and create or revoke API keys.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <EditIn href="/admin/users">Users and roles</EditIn>
          <EditIn href="/admin/api-keys">API keys</EditIn>
        </div>
      </Card>
    </section>
  );
}

// --- Email & notifications ----------------------------------------------------------------------------------------

/** Settings → Email & notifications → Sender & notifications, and the one form for who receives the editorial emails. */
export async function EmailSenderSection() {
  const db = await getDb();
  const [e, seo, admins] = await Promise.all([
    emailSummary(),
    getSeoSettings(),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.user)
      .where(eq(schema.user.role, "admin"))
      .then((r) => Number(r[0]?.n ?? 0))
      .catch(() => 0),
  ]);
  const p = e.active === "disabled" ? null : e.providers[e.active];
  const from = p ? [String(p.fields.fromName ?? ""), p.fields.fromEmail ? `<${String(p.fields.fromEmail)}>` : ""].filter(Boolean).join(" ") : "";
  const list = (xs: string[]) => (xs.length ? `${xs.length} recipient${xs.length === 1 ? "" : "s"}` : "no recipients");
  return (
    <section aria-labelledby="email-sender-title" className="space-y-4">
      <SectionHeading
        id="email-sender-title"
        title="Sender & notifications"
        description="Who the site's email comes from, and every email it sends. The sender is saved with the delivery provider (it must be an address the provider may send as), in Integrations → Email delivery."
        aside={<EditIn href={settingsHref("email")}>Edit the sender</EditIn>}
      />
      <Card>
        <h3 className="font-semibold text-fg">Sender</h3>
        <Rows>
          <Row label="Delivery">{e.active === "disabled" ? (e.envFallback ? "SMTP from the deployment (SMTP_URL)" : "Off: no email is sent") : providerLabels[e.active]}</Row>
          <Row label="From">{from}</Row>
          <Row label="Reply-to">{p ? String(p.fields.replyTo ?? "") : ""}</Row>
        </Rows>
      </Card>
      <Card>
        <h3 className="font-semibold text-fg">What the site sends</h3>
        <Rows>
          <Row label="To the person">Sign-up verification and password resets, demo invitations, and privacy request confirmations.</Row>
          <Row label="To every admin">
            New contact messages and Hire me enquiries, paid calls and paid invoices ({admins} admin{admins === 1 ? "" : "s"}: <Link className="link" href="/admin/users">Users</Link>).
          </Row>
          <Row label="To clients">Invoices and receipts, from Billing → Invoices.</Row>
          <Row label="SEO-AI reports">
            {seo.reports.emailEnabled ? `On, ${list(seo.reports.recipients)}` : "Off"} · turned on or off in <Link className="link" href={settingsHref("reports")}>Editorial → Editorial Settings → Publishing → Editorial Notifications → Reports</Link>
          </Row>
          <Row label="Draft digest">
            {seo.drafts.digest.enabled ? `On, ${list(seo.drafts.digest.recipients)}` : "Off"} · turned on or off in <Link className="link" href={settingsHref("ai")}>Editorial → Editorial Settings → Writing → Content Writing → AI &amp; drafts</Link>
          </Row>
        </Rows>
        <p className="mt-3 text-xs text-fg-subtle">Nothing is sent while delivery is off. The reports and the digest are sent only to the addresses below.</p>
      </Card>
      <Card>
        <div id="notification-recipients" className="scroll-mt-24">
          <h3 className="font-semibold text-fg">Who receives the editorial emails</h3>
          <p className="mt-1 text-sm text-fg-muted">
            The one place these lists are changed. Editorial Settings only turns each email on or off; alerts about stuck items and failed checks after publishing go to both lists.
          </p>
          <div className="mt-4">
            <NotificationRecipientsForm initial={{ "reports.recipients": seo.reports.recipients, "drafts.digest.recipients": seo.drafts.digest.recipients }} />
          </div>
        </div>
      </Card>
    </section>
  );
}
