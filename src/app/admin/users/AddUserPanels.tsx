"use client";

import { useId, useRef, useState } from "react";
import { InlinePanel } from "@/components/admin/InlinePanel";
import { Button, Field, Input, Select } from "@/components/ui/form";

type Which = "invite" | "create" | null;

/**
 * Users (UI plan phase 3, D-335): the list comes first; "Invite demo user" and "Add user with a password" open their
 * forms in place under the buttons (InlinePanel) instead of two large forms above the list. One is open at a time.
 */
export function AddUserPanels({
  invite,
  create,
  passwordHint,
  passwordMin,
  passwordMax,
}: {
  invite: (form: FormData) => Promise<void>;
  create: (form: FormData) => Promise<void>;
  passwordHint: string;
  passwordMin: number;
  passwordMax: number;
}) {
  const [open, setOpen] = useState<Which>(null);
  const id = useId();
  const inviteButton = useRef<HTMLButtonElement>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const close = () => {
    (open === "invite" ? inviteButton : createButton).current?.focus();
    setOpen(null);
  };
  const toggle = (which: Exclude<Which, null>) => setOpen((o) => (o === which ? null : which));
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <Button ref={inviteButton} type="button" variant="secondary" aria-expanded={open === "invite"} aria-controls={`${id}-invite`} onClick={() => toggle("invite")}>
        Invite demo user
      </Button>
      <Button ref={createButton} type="button" variant="secondary" aria-expanded={open === "create"} aria-controls={`${id}-create`} onClick={() => toggle("create")}>
        Add user with a password
      </Button>
      <InlinePanel id={`${id}-invite`} open={open === "invite"} title="Invite a demo user" onClose={close}>
        <p className="text-sm text-fg-muted">
          For product demonstrations. A demo account sees every admin page you see, but cannot save, publish, delete, send or run anything, and cannot download backups. The person gets an email with a
          link to choose a password. Invite as many as you like; ban or delete one to end access.
        </p>
        <form action={invite} className="mt-4 grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto] sm:items-end">
          <Field label="Email" htmlFor="invite-email">
            <Input id="invite-email" name="email" type="email" required maxLength={254} autoComplete="off" placeholder="name@company.com" />
          </Field>
          <Field label="Name" htmlFor="invite-name" optional>
            <Input id="invite-name" name="name" maxLength={80} autoComplete="off" />
          </Field>
          <Button type="submit">Send invitation</Button>
        </form>
      </InlinePanel>
      <InlinePanel id={`${id}-create`} open={open === "create"} title="Add a user with a password" onClose={close}>
        <p className="text-sm text-fg-muted">
          Creates the account straight away with a password you choose, for any role. No email is sent, so share the password yourself.
          {passwordHint}
        </p>
        <form action={create} className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto_minmax(0,1.5fr)_auto] lg:items-end">
          <Field label="Email" htmlFor="create-email">
            <Input id="create-email" name="email" type="email" required maxLength={254} autoComplete="off" placeholder="name@company.com" />
          </Field>
          <Field label="Name" htmlFor="create-name" optional>
            <Input id="create-name" name="name" maxLength={80} autoComplete="off" />
          </Field>
          <Field label="Role" htmlFor="create-role">
            <Select id="create-role" name="role" defaultValue="demo" className="py-2">
              <option value="user">Reader</option>
              <option value="author">Author</option>
              <option value="demo">Demo (read-only)</option>
              <option value="admin">Admin</option>
            </Select>
          </Field>
          <Field label="Password" htmlFor="create-password">
            <Input id="create-password" name="password" type="password" required minLength={passwordMin} maxLength={passwordMax} autoComplete="new-password" />
          </Field>
          <Button type="submit">Create user</Button>
        </form>
      </InlinePanel>
    </div>
  );
}
