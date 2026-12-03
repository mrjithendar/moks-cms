"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Alert, Button } from "@/components/ui/form";
import { downloadJson } from "@/components/privacy/download";
import { requestAccountDeletionAction } from "../actions";

/** Account settings → Your data: download everything the site stores about you. */
export function DownloadMyData() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  async function download() {
    setBusy(true);
    setMessage(null);
    const error = await downloadJson("/api/account/export");
    setBusy(false);
    setMessage(error ? { ok: false, text: error } : { ok: true, text: "Downloaded. The file holds personal data: keep it somewhere private." });
  }
  return (
    <div className="space-y-3">
      <Button type="button" variant="secondary" onClick={() => void download()} loading={busy}>
        Download my data (JSON)
      </Button>
      {message && <Alert tone={message.ok ? "success" : "error"}>{message.text}</Alert>}
    </div>
  );
}

/** Account settings → Delete your account: emails the confirmation link (the server checks everything again). */
export function RequestDeletion({ pendingUntil }: { pendingUntil: string | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string; reauth?: boolean } | null>(null);
  function request() {
    setMessage(null);
    start(async () => {
      const r = await requestAccountDeletionAction();
      if (r.ok) {
        setMessage({ ok: true, text: r.message });
        router.refresh();
      } else setMessage({ ok: false, text: r.error, reauth: r.code === "SESSION_NOT_FRESH" });
    });
  }
  return (
    <div className="space-y-3">
      {pendingUntil && !message && <Alert tone="info">A link to delete your account was emailed to you. It works until {pendingUntil}. Sending a new one replaces it.</Alert>}
      <Button type="button" variant="danger" onClick={request} loading={pending}>
        Email me a link to delete my account
      </Button>
      {message && (
        <Alert tone={message.ok ? "success" : "error"}>
          {message.text}
          {message.reauth && (
            <>
              {" "}
              <Link href="/login?reauth=1&next=%2Faccount%2Fsettings" className="link">
                Sign in again
              </Link>
              .
            </>
          )}
        </Alert>
      )}
    </div>
  );
}
