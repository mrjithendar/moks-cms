"use client";

import Link from "@/components/admin/AdminLink";

/** Where the site's one time zone is changed (owner spec, 15 Dec: one site time zone, read everywhere else). */
export const SITE_TIME_ZONE_HOME = { href: "/admin/appearance?section=general", where: "Appearance → General → Dates" } as const;

/**
 * The time zone of a schedule or a content flow, read from the site (Appearance → General): no form keeps a time zone of
 * its own. A record saved earlier in another zone keeps it, so its runs do not move, until someone chooses the site's.
 */
export function SiteTimeZone({ id, value, site, onChange }: { id: string; value: string; site: string; onChange: (zone: string) => void }) {
  const label = (z: string) => z.replace("_", " ");
  const home = (
    <Link className="link" href={SITE_TIME_ZONE_HOME.href}>
      {SITE_TIME_ZONE_HOME.where}
    </Link>
  );
  return (
    <div className="space-y-1.5" data-time-zone={value}>
      <p id={id} className="text-sm font-medium text-fg">
        Time zone
      </p>
      {value === site ? (
        <p className="text-sm text-fg-muted">
          {label(site)}, the site&apos;s time zone (changed in {home}).
        </p>
      ) : (
        <div className="space-y-1">
          <p className="text-sm text-fg-muted">
            {label(value)}, kept from when this was saved. The site&apos;s time zone is {label(site)} ({home}).
          </p>
          <button type="button" className="text-sm text-accent-text underline" onClick={() => onChange(site)} aria-describedby={id}>
            Use the site&apos;s time zone ({label(site)})
          </button>
        </div>
      )}
    </div>
  );
}
