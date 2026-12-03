import type { Metadata } from "next";
import Link from "next/link";
import { Alert, buttonClass } from "@/components/ui/form";
import { FRESH_SESSION_SECONDS } from "@/lib/auth";
import { providerLabels } from "@/lib/auth-providers";
import { activeProviders } from "@/lib/integrations";
import { authErrorMessage } from "@/lib/auth-errors";
import { formatDate, formatDateTime } from "@/lib/dates";
import { mailConfigured } from "@/lib/mail";
import { erasurePlan, pendingErasure, subjectOfUser } from "@/lib/privacy/service";
import { connectedAccounts } from "@/lib/profile";
import { isFreshSession, requireUser } from "@/lib/session";
import { Section } from "../Section";
import { ConnectedAccounts } from "./ConnectedAccounts";
import { DownloadMyData, RequestDeletion } from "./PrivacyControls";
import { SessionControls } from "./SessionControls";

export const metadata: Metadata = { title: "Account settings" };

export default async function AccountSettingsPage({ searchParams }: { searchParams: Promise<{ linked?: string; error?: string }> }) {
  const user = await requireUser("/account/settings");
  const [accounts, { linked, error }, mailReady, plan, pending] = await Promise.all([
    connectedAccounts(user.id),
    searchParams,
    mailConfigured(),
    erasurePlan(subjectOfUser(user), { self: true }),
    pendingErasure(user.id),
  ]);
  const fresh = isFreshSession(user, FRESH_SESSION_SECONDS);
  const linkedLabel = linked === "google" || linked === "github" ? providerLabels[linked] : null;
  const staff = user.role === "admin" || user.role === "author";

  return (
    <div className="space-y-6">
      {linkedLabel && accounts.some((a) => a.providerId === linked) && <Alert tone="success">{linkedLabel} is now connected. You can use it to sign in.</Alert>}
      {error && <Alert>{authErrorMessage(error)}</Alert>}

      <Section id="email-title" title="Email address">
        <p className="text-[0.9375rem] font-medium text-fg [overflow-wrap:anywhere]">{user.email}</p>
        <p className="mt-1 text-sm leading-6 text-fg-muted">
          {user.emailVerified ? "Verified." : "Not verified."} Your email address is your account identity and cannot be changed here.
        </p>
      </Section>

      <Section
        id="connections-title"
        title="Sign-in methods"
        description="Connect Google or GitHub to sign in with them. Connecting requires signing in to that account; accounts are never linked automatically."
      >
        <ConnectedAccounts
          accounts={accounts.map((a) => ({ id: a.id, providerId: a.providerId, connectedAt: formatDate(a.createdAt.toISOString()) }))}
          available={await activeProviders()}
          fresh={fresh}
        />
      </Section>

      <Section id="sessions-title" title="Sessions" description="Sessions last seven days and are extended while you use the site.">
        <SessionControls />
      </Section>

      {staff && (
        <Section id="workspace-title" title="Editorial workspace">
          <Link href="/admin" className={buttonClass("secondary")}>
            Open the dashboard
          </Link>
        </Section>
      )}

      <Section
        id="data-title"
        title="Your data"
        description="Download a copy of everything this site stores about you, as one JSON file: your account and sign-in history, comments, likes and reports, bookings, payments and invoices addressed to you, messages you sent, and your Python practice data. Nothing is kept on the server after the download."
      >
        <DownloadMyData />
      </Section>

      <Section
        id="delete-title"
        title="Delete your account"
        description="Erases your account and your personal data. Your comments stay, so conversations remain readable, signed “Former member”. Invoices and payments addressed to you are kept for tax and legal reasons."
      >
        <div className="space-y-4">
          <ul className="list-disc space-y-1 pl-5 text-sm leading-6 text-fg-muted">
            {plan.changes.map((c) => (
              <li key={c}>{c}</li>
            ))}
            {plan.kept.map((k) => (
              <li key={k.label}>Kept for tax and legal reasons: {k.label}.</li>
            ))}
          </ul>
          {plan.blockers.length > 0 ? (
            <Alert tone="info">{plan.blockers[0]}</Alert>
          ) : !mailReady ? (
            <Alert>
              Deleting an account is confirmed through a link sent by email, and this site cannot send email at the moment, so no link can be sent and
              nothing has been deleted. Ask the site owner to delete your account, or try again later.
            </Alert>
          ) : !fresh ? (
            <Alert tone="info">
              For your security, deleting your account needs a recent sign-in.{" "}
              <Link href="/login?reauth=1&next=%2Faccount%2Fsettings" className="link">
                Sign in again
              </Link>
              , then come back here.
            </Alert>
          ) : (
            <>
              <p className="text-sm leading-6 text-fg-muted">
                We email you a link. Your account is deleted only when you open it and press “Delete my account”. This cannot be undone.
              </p>
              <RequestDeletion pendingUntil={pending ? formatDateTime(pending.expiresAt.toISOString()) : null} />
            </>
          )}
        </div>
      </Section>
    </div>
  );
}
