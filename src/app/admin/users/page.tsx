import { Flash, type FlashParams } from "@/components/admin/Flash";
import { ConfirmForm } from "@/components/admin/ConfirmForm";
import { SettingsElsewhere } from "@/components/admin/SettingsParts";
import { AdminHeader, StatusPill, Table, td, th } from "@/components/admin/ui";
import { Button, Select } from "@/components/ui/form";
import { adminActor } from "@/lib/admin";
import { formatDate } from "@/lib/dates";
import { flash } from "@/lib/flash";
import { requireRole } from "@/lib/session";
import { PASSWORD_HINT, PASSWORD_MAX, PASSWORD_MIN } from "@/lib/password-policy";
import { settingsHref } from "@/lib/settings-areas";
import { createUser, deleteUser, inviteDemoUser, listUsers, setBanned, setRole } from "@/lib/users";
import { AddUserPanels } from "./AddUserPanels";

export const metadata = { title: "Users" };

async function role(form: FormData) {
  "use server";
  const actor = await adminActor();
  await flash("/admin/users", async () => {
    await setRole(actor, String(form.get("id")), String(form.get("role")));
    return "Role updated.";
  });
}

async function invite(form: FormData) {
  "use server";
  const actor = await adminActor();
  await flash("/admin/users", async () => {
    const email = String(form.get("email") ?? "").trim();
    const result = await inviteDemoUser(actor, { email, name: form.get("name") });
    return result === "resent" ? `A new invitation link was sent to ${email}.` : result === "converted" ? `${email} is now a demo account and has been sent an invitation.` : `Invitation sent to ${email}.`;
  });
}

async function create(form: FormData) {
  "use server";
  const actor = await adminActor();
  await flash("/admin/users", async () => {
    const email = String(form.get("email") ?? "").trim().toLowerCase();
    await createUser(actor, { email, name: form.get("name"), role: form.get("role"), password: form.get("password") });
    return `Account created for ${email}. Share the password with them yourself; no email was sent.`;
  });
}

async function ban(form: FormData) {
  "use server";
  const actor = await adminActor();
  await flash("/admin/users", async () => {
    const banned = form.get("banned") === "true";
    await setBanned(actor, String(form.get("id")), banned);
    return banned ? "User banned and signed out." : "User unbanned.";
  });
}

async function remove(form: FormData) {
  "use server";
  const actor = await adminActor();
  await flash("/admin/users", async () => {
    await deleteUser(actor, String(form.get("id")));
    return "User deleted.";
  });
}

export default async function UsersPage({ searchParams }: { searchParams: FlashParams }) {
  const me = await requireRole("admin");
  const [rows, sp] = await Promise.all([listUsers(), searchParams]);
  return (
    <>
      <AdminHeader title="Users" description="Readers, authors, admins and demo accounts. Authors can write and publish their own posts. Demo accounts see the whole admin but cannot change anything." />
      <Flash ok={sp.ok} error={sp.error} />
      {/* D-335: the list first; the two ways to add someone open in place under their buttons. */}
      <AddUserPanels invite={invite} create={create} passwordHint={PASSWORD_HINT} passwordMin={PASSWORD_MIN} passwordMax={PASSWORD_MAX} />
      <Table stack="grid" head={<tr><th className={th}>User</th><th className={th}>Role</th><th className={th}>Status</th><th className={th}>Joined</th><th className={th}>Actions</th></tr>}>
        {rows.map(({ user: u, profile }) => (
          <tr key={u.id}>
            <td className={td}>
              <p className="font-medium text-fg">{u.name}{u.id === me.id && " (you)"}</p>
              <p className="text-xs font-normal text-fg-muted [overflow-wrap:anywhere]">{u.email}{profile && ` · /authors/${profile}`}</p>
            </td>
            <td data-phone-wide="" className={td}>
              <form action={role} className="flex items-center gap-2">
                <input type="hidden" name="id" value={u.id} />
                <Select name="role" defaultValue={u.role} aria-label={`Role for ${u.name}`} disabled={u.id === me.id} className="py-1.5 max-sm:min-w-0 max-sm:flex-1 sm:w-28">
                  <option value="user">Reader</option>
                  <option value="author">Author</option>
                  <option value="demo">Demo (read-only)</option>
                  <option value="admin">Admin</option>
                </Select>
                {u.id !== me.id && <Button type="submit" variant="secondary" className="px-3 py-1.5">Save</Button>}
              </form>
            </td>
            <td className={td}><StatusPill status={u.banned ? "spam" : u.emailVerified ? "approved" : "pending"} label={u.banned ? "Banned" : u.emailVerified ? "Verified" : "Unverified"} /></td>
            <td className={`${td} whitespace-nowrap`}>{formatDate(u.createdAt.toISOString())}</td>
            <td data-phone-wide="" className={td}>
              {u.id !== me.id && (
                <div className="flex flex-wrap gap-2">
                  {u.role === "demo" && !u.banned && (
                    <form action={invite}>
                      <input type="hidden" name="email" value={u.email} />
                      <Button type="submit" variant="secondary" className="px-3 py-1.5">Resend invite</Button>
                    </form>
                  )}
                  <form action={ban}>
                    <input type="hidden" name="id" value={u.id} />
                    <input type="hidden" name="banned" value={u.banned ? "false" : "true"} />
                    <Button type="submit" variant="secondary" className="px-3 py-1.5">{u.banned ? "Unban" : "Ban"}</Button>
                  </form>
                  <ConfirmForm action={remove} confirm={`Delete the account ${u.email}? This can't be undone.`}>
                    <input type="hidden" name="id" value={u.id} />
                    <Button type="submit" variant="ghost" className="px-3 py-1.5">Delete</Button>
                  </ConfirmForm>
                </div>
              )}
            </td>
          </tr>
        ))}
      </Table>
      <SettingsElsewhere href={settingsHref("members")}>
        sign-in providers, human verification, members-only articles and profile pictures are in Settings → Users &amp; access.
      </SettingsElsewhere>
    </>
  );
}
