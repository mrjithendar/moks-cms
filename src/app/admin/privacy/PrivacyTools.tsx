"use client";

import Link from "@/components/admin/AdminLink";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { downloadJson } from "@/components/privacy/download";
import { Alert, Button, Field, Input } from "@/components/ui/form";
import type { ErasurePlan, KeptRecord } from "@/lib/privacy/service";
import { eraseAction, previewErasureAction } from "./actions";

const REAUTH = "/login?reauth=1&next=%2Fadmin%2Fprivacy";

/** Download everything stored about an address (the route records and audits it; the file is never stored). */
export function ExportForPerson() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  async function download(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    const error = await downloadJson("/api/admin/privacy/export", { email });
    setBusy(false);
    setMessage(error ? { ok: false, text: error } : { ok: true, text: "Downloaded. Send it to the person through a private channel, then delete your copy." });
    if (!error) router.refresh();
  }
  return (
    <form onSubmit={(e) => void download(e)} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <Field label="Email address" htmlFor="export-email">
          <Input id="export-email" type="email" required maxLength={254} autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" />
        </Field>
        <Button type="submit" variant="secondary" loading={busy}>
          Download data (JSON)
        </Button>
      </div>
      {message && <Alert tone={message.ok ? "success" : "error"}>{message.text}</Alert>}
    </form>
  );
}

function KeptList({ kept }: { kept: KeptRecord[] }) {
  if (kept.length === 0) return null;
  return (
    <div>
      <p className="text-sm font-medium text-fg">Kept for tax and legal reasons</p>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-sm leading-6 text-fg-muted">
        {kept.map((k) => (
          <li key={k.label}>{k.label}</li>
        ))}
      </ul>
    </div>
  );
}

/** Erase on a person's behalf: look the address up, see what would happen, type the address again, erase. */
export function EraseForPerson({ fresh }: { fresh: boolean }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [plan, setPlan] = useState<ErasurePlan | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string; reauth?: boolean; kept?: KeptRecord[] } | null>(null);

  function review(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);
    setPlan(null);
    setConfirmation("");
    start(async () => {
      const r = await previewErasureAction(email);
      if (r.ok) setPlan(r.plan);
      else setMessage({ ok: false, text: r.error, reauth: r.reauth });
    });
  }

  function erase(e: React.FormEvent) {
    e.preventDefault();
    if (!plan) return;
    setMessage(null);
    start(async () => {
      const r = await eraseAction(plan.email, confirmation);
      if (r.ok) {
        setMessage({ ok: true, text: r.message, kept: r.kept });
        setPlan(null);
        setEmail("");
        setConfirmation("");
        router.refresh();
      } else setMessage({ ok: false, text: r.error, reauth: r.reauth });
    });
  }

  return (
    <div className="space-y-4">
      {!fresh && (
        <Alert tone="info">
          Erasing needs a sign-in from the last hour.{" "}
          <Link href={REAUTH} className="link">
            Sign in again
          </Link>{" "}
          before you erase (you can review an address now).
        </Alert>
      )}
      <form onSubmit={review} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <Field label="Email address" htmlFor="erase-email">
          <Input id="erase-email" type="email" required maxLength={254} autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" />
        </Field>
        <Button type="submit" variant="secondary" loading={pending && !plan}>
          Review erasure
        </Button>
      </form>

      {plan && (
        <div className="space-y-4 rounded-lg border border-line p-4">
          <p className="text-sm text-fg">
            {plan.account ? (
              <>
                Account <strong>{plan.account.name}</strong> ({plan.email}, {plan.account.role})
              </>
            ) : (
              <>No account uses {plan.email}; only records filed under the address.</>
            )}
          </p>
          {plan.previousErasures.length > 0 && (
            <Alert tone="info">This address was erased before ({plan.previousErasures.map((d) => d.slice(0, 10)).join(", ")}). Anything listed here came back since, for example from a restored backup.</Alert>
          )}
          {plan.empty ? (
            <Alert tone="info">Nothing is stored about this address.</Alert>
          ) : (
            <>
              <ul className="list-disc space-y-1 pl-5 text-sm leading-6 text-fg-muted">
                {plan.changes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
              <KeptList kept={plan.kept} />
              {plan.blockers.length > 0 ? (
                <Alert>{plan.blockers[0]}</Alert>
              ) : (
                <form onSubmit={erase} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                  <Field label="Type the email address to confirm" htmlFor="erase-confirm" hint="This cannot be undone.">
                    <Input id="erase-confirm" required maxLength={254} autoComplete="off" value={confirmation} onChange={(e) => setConfirmation(e.target.value)} placeholder={plan.email} />
                  </Field>
                  <Button type="submit" variant="danger" loading={pending} disabled={confirmation.trim().toLowerCase() !== plan.email}>
                    Erase now
                  </Button>
                </form>
              )}
            </>
          )}
        </div>
      )}

      {message && (
        <Alert tone={message.ok ? "success" : "error"}>
          {message.text}
          {message.reauth && (
            <>
              {" "}
              <Link href={REAUTH} className="link">
                Sign in again
              </Link>
              .
            </>
          )}
          {message.kept && message.kept.length > 0 && <span className="block">Kept for tax and legal reasons: {message.kept.map((k) => k.label).join("; ")}.</span>}
        </Alert>
      )}
    </div>
  );
}
