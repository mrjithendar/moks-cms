import { runtimeEnv } from "@/lib/runtime-env";
import { SectionHeading } from "@/components/admin/SettingsParts";
import { Card } from "@/components/admin/ui";
import { webhookToken } from "@/lib/alerts/alertmanager";
import { emailSummary } from "@/lib/mail";
import { requireRole } from "@/lib/session";
import { AlertTest } from "./AlertTest";
import { EmailSettings } from "./EmailSettings";

/** Settings → Integrations → Email delivery and Email & notifications → Test message (Settings → Email until D-154; its own page, /admin/email, until 2026-11-26): the provider and sender, or a test message. */
async function EmailPart({ part }: { part: "provider" | "test" }) {
  const me = await requireRole("admin");
  const e = await emailSummary();
  return (
    <section aria-labelledby={`email-${part}-title`} className="space-y-4">
      <SectionHeading
        id={`email-${part}-title`}
        title={part === "provider" ? "Email provider" : "Test message"}
        description={
          part === "provider" ? (
            <>
              Outgoing email: sign-up verification, password resets, invitations and contact-form notifications. Keys are encrypted at rest and never shown again. Setup steps per
              provider: <code>docs/EMAIL.md</code>.
            </>
          ) : (
            "Sends a message through the saved provider, to check that email arrives, or a test alert through the alert webhook."
          )
        }
      />
      <Card>
        <EmailSettings key={part} initial={e} adminEmail={me.email} part={part} />
      </Card>
      {part === "test" && (
        <Card>
          <AlertTest webhookOn={!!webhookToken(await runtimeEnv())} />
        </Card>
      )}
    </section>
  );
}

export const EmailProviderSection = () => EmailPart({ part: "provider" });
export const EmailTestSection = () => EmailPart({ part: "test" });
