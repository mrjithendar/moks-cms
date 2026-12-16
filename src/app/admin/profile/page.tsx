import { asc, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { Flash, type FlashParams } from "@/components/admin/Flash";
import { AdminHeader, Card, StatusPill } from "@/components/admin/ui";
import { Button, Field, Input, Select, Textarea } from "@/components/ui/form";
import { getDb, schema } from "@/db";
import { staffActor } from "@/lib/admin";
import { audit } from "@/lib/audit";
import { invalidateContent } from "@/lib/content";
import { addExperience, ExperienceError, experienceState, listExperiences, mayManage, parseExperienceInput, revokeExperience } from "@/lib/editorial/author-experience";
import { flash } from "@/lib/flash";
import { PostError } from "@/lib/posts";
import { requireRole } from "@/lib/session";

export const metadata = { title: "Author profile" };

const profileInput = z.object({
  displayName: z.string().trim().min(2).max(80),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "URL slug must be kebab-case").max(60),
  jobTitle: z.string().trim().max(120),
  bio: z.string().max(20_000),
  sameAs: z.array(z.url({ protocol: /^https$/ })).max(10),
  // KAN-168 (D-388): what the author knows and how they like to write, given to the writer as data.
  expertise: z.array(z.string().trim().min(1).max(60)).max(20),
  writingPreferences: z.string().max(2000),
});

/** An admin may open another author's experiences with ?author=<user id>; everyone else sees their own. */
const back = (authorId: string, self: string) => (authorId === self ? "/admin/profile#experiences" : `/admin/profile?author=${encodeURIComponent(authorId)}#experiences`);

/** ExperienceError carries an actionable sentence; the flash helper shows PostError messages as they are. */
const asPostError = (e: unknown) => (e instanceof ExperienceError ? new PostError(e.message, e.status) : e);

async function addExperienceAction(form: FormData) {
  "use server";
  const actor = await staffActor();
  const authorId = String(form.get("authorId") ?? actor.id);
  await flash(back(authorId, actor.id), async () => {
    try {
      const input = parseExperienceInput({ statement: form.get("statement"), scope: form.get("scope"), topics: form.get("topics"), happenedOn: form.get("happenedOn"), expiresAt: form.get("expiresAt") });
      await addExperience(await getDb(), actor, authorId, input);
    } catch (e) {
      throw asPostError(e);
    }
    return "Experience approved. The writer and the quality check use it from the next draft on.";
  });
}

async function revokeExperienceAction(form: FormData) {
  "use server";
  const actor = await staffActor();
  const authorId = String(form.get("authorId") ?? actor.id);
  await flash(back(authorId, actor.id), async () => {
    try {
      const changed = await revokeExperience(await getDb(), actor, String(form.get("id") ?? ""));
      return changed ? "Experience revoked. It no longer supports first-person claims." : "That experience was already revoked.";
    } catch (e) {
      throw asPostError(e);
    }
  });
}

async function save(form: FormData) {
  "use server";
  const actor = await staffActor();
  await flash("/admin/profile", async () => {
    const parsed = profileInput.safeParse({
      displayName: form.get("displayName"),
      slug: form.get("slug"),
      jobTitle: form.get("jobTitle") ?? "",
      bio: form.get("bio") ?? "",
      sameAs: String(form.get("sameAs") ?? "").split("\n").map((s) => s.trim()).filter(Boolean),
      expertise: [...new Set(String(form.get("expertise") ?? "").split(/[,\n]/).map((s) => s.trim().toLowerCase()).filter(Boolean))],
      writingPreferences: String(form.get("writingPreferences") ?? "").trim(),
    });
    if (!parsed.success) throw new PostError("The profile is not valid.", 400, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
    const v = parsed.data;
    const db = await getDb();
    const values = { displayName: v.displayName, slug: v.slug, jobTitle: v.jobTitle || null, bio: v.bio, sameAs: v.sameAs, expertise: v.expertise, writingPreferences: v.writingPreferences, updatedAt: new Date() };
    try {
      await db.insert(schema.authorProfile).values({ userId: actor.id, ...values }).onConflictDoUpdate({ target: schema.authorProfile.userId, set: values });
    } catch {
      throw new PostError(`The URL slug "${v.slug}" is taken by another author.`, 409);
    }
    await audit(actor, "profile.update", actor.id);
    invalidateContent();
    revalidatePath("/", "layout");
    return "Profile saved.";
  });
}

const STATE_TONE: Record<string, string> = { active: "published", pending: "draft", revoked: "spam", expired: "archived" };

export default async function ProfilePage({ searchParams }: { searchParams: FlashParams }) {
  const user = await requireRole("admin", "author");
  const db = await getDb();
  const [p] = await db.select().from(schema.authorProfile).where(eq(schema.authorProfile.userId, user.id));
  const sp = await searchParams;
  const asked = typeof sp.author === "string" && sp.author ? sp.author : user.id;
  const authorId = mayManage(user, asked) ? asked : user.id;
  const authors =
    user.role === "admin"
      ? await db
          .select({ id: schema.user.id, name: schema.user.name })
          .from(schema.user)
          .where(inArray(schema.user.role, ["admin", "author"]))
          .orderBy(asc(schema.user.name))
      : [];
  const experiences = await listExperiences(db, authorId);
  const now = new Date();
  const forOther = authorId !== user.id;
  return (
    <>
      <AdminHeader title="Author profile" description={p ? `Public at /authors/${p.slug}` : "Create the public profile shown on your posts."} />
      <Flash ok={sp.ok} error={sp.error} />
      <Card>
        <form action={save} className="grid gap-5 sm:grid-cols-2">
          <Field label="Display name" htmlFor="displayName"><Input id="displayName" name="displayName" defaultValue={p?.displayName ?? user.name} required /></Field>
          <Field label="Profile URL slug" htmlFor="slug" hint="jithendar.com/authors/…"><Input id="slug" name="slug" defaultValue={p?.slug ?? ""} required className="font-mono text-sm" /></Field>
          <div className="sm:col-span-2"><Field label="Job title" htmlFor="jobTitle"><Input id="jobTitle" name="jobTitle" defaultValue={p?.jobTitle ?? ""} /></Field></div>
          <div className="sm:col-span-2"><Field label="Bio (Markdown)" htmlFor="bio"><Textarea id="bio" name="bio" rows={8} defaultValue={p?.bio ?? ""} /></Field></div>
          <div className="sm:col-span-2"><Field label="Areas of expertise" htmlFor="expertise" hint="Comma separated, e.g. kafka, kubernetes, platform engineering. The writer gets these as background, never as permission to claim experience."><Input id="expertise" name="expertise" defaultValue={(p?.expertise ?? []).join(", ")} /></Field></div>
          <div className="sm:col-span-2"><Field label="Writing preferences" htmlFor="writingPreferences" hint="How you like your drafts to read (tone, words to avoid). The site's style guide still applies."><Textarea id="writingPreferences" name="writingPreferences" rows={3} defaultValue={p?.writingPreferences ?? ""} maxLength={2000} /></Field></div>
          <div className="sm:col-span-2"><Field label="Profile links" htmlFor="sameAs" hint="One https:// URL per line (GitHub, LinkedIn, X…)."><Textarea id="sameAs" name="sameAs" rows={3} defaultValue={(p?.sameAs ?? []).join("\n")} className="font-mono text-sm" /></Field></div>
          <div><Button type="submit">Save profile</Button></div>
        </form>
      </Card>
      <details id="experiences" className="group mt-6 rounded-xl border border-line bg-surface" open={experiences.length > 0 || forOther || undefined}>
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-4 text-sm font-semibold text-fg [&::-webkit-details-marker]:hidden">
          Approved experiences ({experiences.filter((e) => experienceState(e, now) === "active").length} active)
          <span aria-hidden="true" className="text-fg-subtle transition-transform group-open:rotate-180">⌄</span>
        </summary>
        <div className="grid gap-5 border-t border-line p-4 text-sm">
          <p className="text-fg-muted">
            An AI draft may say “we ran this in production” only when an approved experience, lab result or the author notes on its calendar item back it. Add what you have really done, where, and for how long it holds. Only you or an admin can add or revoke your experiences; each change is audited.
          </p>
          {authors.length > 0 && (
            <form method="get" action="/admin/profile#experiences" className="flex flex-wrap items-end gap-2">
              <Field label="Author" htmlFor="author">
                <Select id="author" name="author" defaultValue={authorId}>
                  {authors.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                      {a.id === user.id ? " (you)" : ""}
                    </option>
                  ))}
                </Select>
              </Field>
              <Button type="submit" variant="secondary">Show</Button>
            </form>
          )}
          {experiences.length === 0 ? (
            <p className="text-fg-muted">No experiences yet. First-person claims in AI drafts are held for review until one matches.</p>
          ) : (
            <ul className="grid gap-3">
              {experiences.map((e) => {
                const state = experienceState(e, now);
                return (
                  <li key={e.id} className="flex flex-col gap-2 rounded-lg border border-line p-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <p className="break-words text-fg">{e.statement}</p>
                      <p className="mt-1 text-xs text-fg-muted">
                        {[e.scope && `Where: ${e.scope}`, e.topics.length > 0 && `Topics: ${e.topics.join(", ")}`, e.happenedOn && `When: ${e.happenedOn}`, e.expiresAt && `Valid until ${e.expiresAt.toISOString().slice(0, 10)}`].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <StatusPill status={STATE_TONE[state] ?? "draft"} label={state} />
                      {!e.revokedAt && (
                        <form action={revokeExperienceAction}>
                          <input type="hidden" name="id" value={e.id} />
                          <input type="hidden" name="authorId" value={authorId} />
                          <Button type="submit" variant="secondary" size="sm" aria-label={`Revoke: ${e.statement.slice(0, 60)}`}>Revoke</Button>
                        </form>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <form action={addExperienceAction} className="grid gap-4 sm:grid-cols-2">
            <input type="hidden" name="authorId" value={authorId} />
            <div className="sm:col-span-2"><Field label="Experience" htmlFor="statement" hint="One sentence, as it happened, e.g. “We ran Kafka on EKS in production for two years.”"><Textarea id="statement" name="statement" rows={2} required minLength={10} maxLength={1000} /></Field></div>
            <Field label="Where it happened" htmlFor="scope" hint="Company, team or environment. A draft cannot move it elsewhere."><Input id="scope" name="scope" maxLength={300} /></Field>
            <Field label="Topics" htmlFor="topics" hint="Comma separated; matched against the article's topic."><Input id="topics" name="topics" /></Field>
            <Field label="When it happened" htmlFor="happenedOn"><Input id="happenedOn" name="happenedOn" type="date" /></Field>
            <Field label="Valid until" htmlFor="expiresAt" hint="Leave empty when it does not expire."><Input id="expiresAt" name="expiresAt" type="date" /></Field>
            <div className="sm:col-span-2"><Button type="submit">{forOther ? "Approve experience for this author" : "Approve experience"}</Button></div>
          </form>
        </div>
      </details>
    </>
  );
}
