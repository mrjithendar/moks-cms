"use client";

import { useEffect, useState, useTransition } from "react";
import { Alert, Button } from "@/components/ui/form";
import { clearPrivateBrowserData, forgetAdminBar } from "@/lib/sign-out";
import { confirmAccountDeletionAction } from "../actions";

/**
 * The button on the page the emailed link opens. A link alone never deletes anything (mail scanners open links): the
 * person presses this, and the server checks the link again.
 */
export function ConfirmDeletion({ token }: { token: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  function confirmDelete() {
    setError(null);
    start(async () => {
      // Redirects to the "deleted" page on success.
      const r = await confirmAccountDeletionAction(token);
      if (!r.ok) setError(r.error);
    });
  }
  return (
    <div className="space-y-3">
      <Button type="button" variant="danger" onClick={confirmDelete} loading={pending}>
        Delete my account
      </Button>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}

/** On the "deleted" page: remove what this browser kept for the account (editor drafts, the admin bar hint). */
export function ForgetThisBrowser() {
  useEffect(() => {
    clearPrivateBrowserData();
    forgetAdminBar();
  }, []);
  return null;
}
