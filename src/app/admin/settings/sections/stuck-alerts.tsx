import { StuckAlertsCard } from "@/components/editorial/StuckAlertsCard";
import { getStuckSettings } from "@/lib/editorial/stuck-alerts";
import { getSeoSettings } from "@/lib/seo-intel/settings";

/** Editorial → Editorial Settings → Publishing → Editorial Notifications → Stuck items (D-192): the threshold of the stuck-item banner and its opt-in email. */
export default async function StuckAlertsSection() {
  const [settings, seo] = await Promise.all([getStuckSettings(), getSeoSettings().catch(() => null)]);
  const recipients = seo ? new Set([...seo.drafts.digest.recipients, ...seo.reports.recipients]).size : 0;
  return <StuckAlertsCard initial={settings} recipients={recipients} />;
}
