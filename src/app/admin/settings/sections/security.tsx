import { sql } from "drizzle-orm";
import Link from "@/components/admin/AdminLink";
import type { ReactNode } from "react";
import { Card } from "@/components/admin/ui";
import { buttonClass } from "@/components/ui/form";
import { getDb, schema } from "@/db";
import { AUTH_RATE_LIMIT_RULES, FRESH_SESSION_SECONDS, SESSION_EXPIRES_SECONDS, SESSION_UPDATE_AGE_SECONDS } from "@/lib/auth-policy";
import { mailConfigured } from "@/lib/mail";
import { PASSWORD_HINT } from "@/lib/password-policy";
import { effectiveEnv } from "@/lib/runtime-settings";
import { securityOverview } from "@/lib/security";
import { settingsHref } from "@/lib/settings-areas";
import { Row, Rows } from "./overviews";

/**
 * Admin settings → Security & privacy (D-169): how sign-in is protected, sessions, API keys, the audit log, privacy
 * requests and how long data is kept, as they are now. Like the other overview sections (overviews.tsx) it is read
 * only: what is fixed in the site's code says so (lib/auth-policy.ts, lib/password-policy.ts), and everything that can
 * be changed links to the one place it is changed. No value here is a second copy of a setting.
 */

/** A length of time in its largest whole unit: `amount` "1 hour", "7 days"; `span` "hour", "10 minutes" (per…, within the last…). */
function unitOf(seconds: number): [number, string] {
  return seconds % 86_400 === 0 ? [seconds / 86_400, "day"] : seconds % 3600 === 0 ? [seconds / 3600, "hour"] : seconds % 60 === 0 ? [seconds / 60, "minute"] : [seconds, "second"];
}
const amount = (seconds: number) => {
  const [n, unit] = unitOf(seconds);
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
};
const span = (seconds: number) => {
  const [n, unit] = unitOf(seconds);
  return n === 1 ? unit : amount(seconds);
};
const limit = (path: string) => {
  const r = AUTH_RATE_LIMIT_RULES[path];
  return r ? `${r.max} per ${span(r.window)}` : "";
};

const Go = ({ href, children }: { href: string; children: ReactNode }) => (
  <Link href={href} className={buttonClass("secondary", "sm")}>
    {children}
  </Link>
);

function CardHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold text-fg">{title}</h3>
      {children && <div className="flex flex-wrap gap-2">{children}</div>}
    </div>
  );
}

/** Counts from the records; a failure leaves the number out, never the page. */
async function counts() {
  const db = await getDb();
  const [keys, privacy, recent] = await Promise.all([
    db
      .select({ active: sql<number>`count(*) filter (where ${schema.apiKey.revokedAt} is null and (${schema.apiKey.expiresAt} is null or ${schema.apiKey.expiresAt} > now()))::int`, total: sql<number>`count(*)::int` })
      .from(schema.apiKey)
      .then((r) => r[0] ?? null)
      .catch(() => null),
    db
      .select({ pending: sql<number>`count(*) filter (where ${schema.privacyRequest.status} = 'pending')::int`, total: sql<number>`count(*)::int` })
      .from(schema.privacyRequest)
      .then((r) => r[0] ?? null)
      .catch(() => null),
    securityOverview(24).catch(() => null),
  ]);
  return { keys, privacy, recent };
}

export default async function SecuritySection() {
  const [env, mail, { keys, privacy, recent }] = await Promise.all([effectiveEnv(), mailConfigured().catch(() => false), counts()]);
  const turnstile = Boolean(env.TURNSTILE_SITE_KEY?.trim() && env.TURNSTILE_SECRET_KEY?.trim());
  return (
    <div className="space-y-4">
      <Card>
        <CardHead title="Sign-in protection">
          <Go href={settingsHref("sign-in")}>Sign-in methods</Go>
        </CardHead>
        <Rows>
          <Row label="Passwords">{PASSWORD_HINT} Fixed in the site&apos;s code.</Row>
          <Row label="Email verification">{mail ? "New addresses confirm by email before they can sign in." : "Off while email delivery is not set up (nobody could receive the link)."}</Row>
          <Row label="Human verification">
            {turnstile ? "Cloudflare Turnstile on sign-in, sign-up and the contact form" : "Off: no Turnstile keys"} · <Link className="link" href={settingsHref("turnstile")}>Integrations → Cloudflare Turnstile</Link>
          </Row>
          <Row label="Attempts allowed">
            Email sign-in {limit("/sign-in/email")}, sign-up {limit("/sign-up/email")}, password-reset emails {limit("/request-password-reset")}, per address they come from. Fixed in the site&apos;s code.
          </Row>
        </Rows>
      </Card>

      <Card>
        <CardHead title="Sessions" />
        <Rows>
          <Row label="How long a sign-in lasts">
            {amount(SESSION_EXPIRES_SECONDS)}, extended once every {span(SESSION_UPDATE_AGE_SECONDS)} while it is used.
          </Row>
          <Row label="Changing connected accounts">Needs a sign-in within the last {span(FRESH_SESSION_SECONDS)}.</Row>
          <Row label="After a password reset">Every session of that account is signed out.</Row>
        </Rows>
        <p className="mt-3 text-xs text-fg-subtle">These are fixed in the site&apos;s code; there is no setting for them.</p>
      </Card>

      <Card>
        <CardHead title="Activity and access">
          <Go href="/admin/audit">Audit log</Go>
          <Go href="/admin/api-keys">API keys</Go>
        </CardHead>
        <Rows>
          <Row label="Last 24 hours">
            {recent ? (
              <>
                {recent.failedLogins} failed sign-in{recent.failedLogins === 1 ? "" : "s"}, {recent.rateLimited + recent.captchaFailed} blocked, {recent.successfulLogins} successful
                {recent.findings.length > 0 && (
                  <>
                    {" "}
                    ·{" "}
                    <Link className="link font-medium" href="/admin/audit">
                      {recent.findings.length} to look at
                    </Link>
                  </>
                )}
              </>
            ) : (
              ""
            )}
          </Row>
          <Row label="API keys">{keys ? `${keys.active} active of ${keys.total}` : ""}</Row>
          <Row label="MCP access">
            Which MCP clients are connected and what they may do · <Link className="link" href={settingsHref("mcp")}>AI &amp; SEO → MCP</Link>
          </Row>
        </Rows>
      </Card>

      <Card>
        <CardHead title="Privacy">
          <Go href="/admin/privacy">Privacy requests</Go>
        </CardHead>
        <Rows>
          <Row label="Requests">{privacy ? `${privacy.pending} waiting for the person to confirm, ${privacy.total} in all` : ""}</Row>
          <Row label="What readers can do">Export their data or erase their account from their account settings; an admin can do either on their behalf.</Row>
        </Rows>
      </Card>

      <Card>
        <CardHead title="How long data is kept" />
        <Rows>
          <Row label="Run history and logs">
            <Link className="link" href={settingsHref("runs")}>
              AI &amp; SEO → Run history
            </Link>
          </Row>
          <Row label="Search Console and GA4 data">
            <Link className="link" href={settingsHref("data")}>
              System &amp; operations → Data sync
            </Link>
          </Row>
          <Row label="Backups">
            <Link className="link" href={settingsHref("backups")}>
              System &amp; operations → Backups
            </Link>
          </Row>
          <Row label="Python practice">
            <Link className="link" href={settingsHref("practice")}>
              Python practice
            </Link>
          </Row>
        </Rows>
      </Card>
    </div>
  );
}
