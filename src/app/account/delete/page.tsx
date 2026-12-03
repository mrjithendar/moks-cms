import type { Metadata } from "next";
import Link from "next/link";
import { Alert, buttonClass } from "@/components/ui/form";
import { formatDateTime } from "@/lib/dates";
import { checkErasureLink, completedErasure, LINK_PROBLEMS } from "@/lib/privacy/service";
import { Section } from "../Section";
import { ConfirmDeletion, ForgetThisBrowser } from "./ConfirmDeletion";

// The link carries a one-time token: never sent on as a referrer.
export const metadata: Metadata = { title: "Delete your account", referrer: "no-referrer" };

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/**
 * Where the emailed deletion link lands (lib/privacy, D-139). The signed link is the proof, so no sign-in is needed; it
 * shows what will be erased and kept, and deletes nothing until the person presses the button. `?done=<request>` is
 * the page after it, with counts only.
 */
export default async function DeleteAccountPage({ searchParams }: { searchParams: Promise<{ token?: string; done?: string }> }) {
  const { token, done } = await searchParams;

  if (done) {
    const result = await completedErasure(done);
    if (!result) return <Alert>That page has nothing to show.</Alert>;
    const kept = (result.kept.invoices ?? 0) + (result.kept.payments ?? 0);
    return (
      <Section id="deleted-title" title="Your account has been deleted">
        <ForgetThisBrowser />
        <div className="space-y-3 text-[0.9375rem] leading-7 text-fg-muted">
          <p>Your account and personal data were erased{result.completedAt ? ` on ${formatDateTime(result.completedAt.toISOString())}` : ""}. You are signed out.</p>
          {(result.counts.commentsAnonymised ?? 0) > 0 && <p>{plural(result.counts.commentsAnonymised!, "comment")} stay so conversations remain readable, signed “Former member”.</p>}
          {kept > 0 && <p>Kept for tax and legal reasons: {plural(result.kept.invoices ?? 0, "invoice")} and {plural(result.kept.payments ?? 0, "payment")} addressed to you. The email we sent lists them.</p>}
          <p>Backups made before today still hold the old data until they are replaced; it is erased again if one is ever restored.</p>
          <Link href="/" className={buttonClass("secondary")}>
            Back to the home page
          </Link>
        </div>
      </Section>
    );
  }

  const check = await checkErasureLink(token);
  if (!check.ok) {
    return (
      <Section id="delete-title" title="Delete your account">
        <div className="space-y-4">
          <Alert tone={check.reason === "used" ? "info" : "error"}>{LINK_PROBLEMS[check.reason]}</Alert>
          {check.reason !== "used" && (
            <Link href="/account/settings" className={buttonClass("secondary")}>
              Account settings
            </Link>
          )}
        </div>
      </Section>
    );
  }

  const { plan } = check;
  return (
    <Section id="delete-title" title="Delete your account" description={`The account ${plan.email}. This cannot be undone.`}>
      <div className="space-y-4">
        <ul className="list-disc space-y-1 pl-5 text-sm leading-6 text-fg-muted">
          {plan.changes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        {plan.kept.length > 0 && (
          <div>
            <p className="text-sm font-medium text-fg">Kept for tax and legal reasons</p>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-sm leading-6 text-fg-muted">
              {plan.kept.map((k) => (
                <li key={k.label}>{k.label}</li>
              ))}
            </ul>
          </div>
        )}
        {plan.blockers.length > 0 ? <Alert tone="info">{plan.blockers[0]}</Alert> : <ConfirmDeletion token={token!} />}
      </div>
    </Section>
  );
}
