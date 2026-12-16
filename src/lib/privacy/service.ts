import "server-only";
import { and, count, desc, eq, ne, or, sql, type SQL } from "drizzle-orm";
import { getDb, schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { siteUrl } from "@/config/site";
import { audit } from "../audit";
import { FRESH_SESSION_SECONDS } from "../auth";
import { readCatalog } from "../backup/catalog";
import { invalidateContent } from "../content";
import { formatMoney } from "../invoice-math";
import { log } from "../log";
import { mailConfigured, sendMail } from "../mail";
import { exportPracticeData } from "../practice/profile";
import { PostError } from "../posts";
import { deleteOwnAvatar } from "../profile";
import { isFreshSession, type SessionUser } from "../session";
import { getSettings } from "../settings";
import { endSessions } from "../users";
import { ATTRIBUTION_COLUMN, ERASED_LABEL, INVENTORY, NOT_LINKED } from "./inventory";
import { emailHash, ERASURE_LINK_HOURS, erasureSignatureValid, normalEmail, parseErasureToken, signErasureToken } from "./tokens";

/**
 * Personal-data export and erasure (D-139, docs/PRIVACY.md). What each table holds and what happens to it is
 * lib/privacy/inventory.ts; this file carries it out.
 *
 * - Export: everything stored about a person (their account, and what is filed under their email address), as one JSON
 *   document, handed straight to the browser and never stored. A privacy_request row and an audit entry record that it
 *   happened, with counts only.
 * - Erasure, by the person: requested from Account settings with a recent sign-in; it runs only after they open the
 *   signed, expiring link emailed to them and confirm. By an admin: on Admin → Privacy requests, with a recent sign-in
 *   and the address typed again. Either way it runs in one transaction, refuses the last admin and an account that
 *   still owns posts, anonymises comments, and keeps invoices and payments (tax records), listing them.
 */

export type Subject = { userId: string | null; email: string };
type Exec = Pick<Db, "execute">;
type UserRow = typeof schema.user.$inferSelect;

/** Serialises erasures (and the last-admin check inside them). */
const ERASE_LOCK_ID = 7_250_039;

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/;
const rows = async <T>(db: Exec, query: SQL) => rowsOf<T>(await db.execute(query));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const requestTarget = (id: string) => `privacy_request:${id}`;

export const SIGN_IN_AGAIN =
  "For your security, sign in again before deleting your account (you signed in more than an hour ago). Nothing was deleted.";
export const ADMIN_SIGN_IN_AGAIN = "Erasing personal data needs a recent sign-in: sign in again, then repeat the erasure. Nothing was erased.";
export const MAIL_OFF =
  "Deleting an account is confirmed through a link sent by email, and this site cannot send email at the moment. Nothing was deleted and no email was sent. Ask the site owner to delete your account, or try again later.";

/** The person an email address stands for: their account when there is one, and the address itself. */
export async function subjectFor(rawEmail: unknown): Promise<{ subject: Subject; user: UserRow | null }> {
  const email = typeof rawEmail === "string" ? normalEmail(rawEmail) : "";
  if (!EMAIL.test(email) || email.length > 254) throw new PostError("Enter a valid email address.");
  const db = await getDb();
  const [user] = await db.select().from(schema.user).where(sql`lower(${schema.user.email}) = ${email}`).limit(1);
  return { subject: { userId: user?.id ?? null, email: user ? normalEmail(user.email) : email }, user: user ?? null };
}

export const subjectOfUser = (u: { id: string; email: string }): Subject => ({ userId: u.id, email: normalEmail(u.email) });

// --- Export --------------------------------------------------------------------------------------------------

/** Everything stored about a person, keyed as INVENTORY's `exported` paths say. Never written anywhere. */
export async function collectPersonalData(subject: Subject, now = new Date()) {
  const db = await getDb();
  const email = normalEmail(subject.email);
  const id = subject.userId;
  const mine = async (query: SQL) => (id ? rows<Record<string, unknown>>(db, query) : []);
  const [u] = id ? await db.select().from(schema.user).where(eq(schema.user.id, id)) : [];
  const settings = await getSettings();
  return {
    format: "moks-personal-data",
    version: 1,
    exportedAt: now.toISOString(),
    site: siteUrl(),
    about: [
      `Everything ${settings.siteName} stores about ${email}: the account (when there is one) and the records filed under this email address.`,
      "Left out on purpose: password hashes, session and API key tokens, and sign-in provider tokens (they are secrets, not information about you).",
      ...NOT_LINKED.map((n) => `Not included: ${n.what}, because they are ${n.why}.`),
    ],
    subject: { email, accountId: u?.id ?? null },
    account: u
      ? { id: u.id, name: u.name, email: u.email, emailVerified: u.emailVerified, image: u.image, bio: u.bio, website: u.website, socialLinks: u.socialLinks, role: u.role, banned: u.banned, banReason: u.banReason, banExpires: u.banExpires, createdAt: u.createdAt, updatedAt: u.updatedAt }
      : null,
    signInMethods: await mine(sql`select provider_id, account_id, scope, created_at, updated_at from account where user_id = ${id} order by created_at`),
    sessions: await mine(sql`select created_at, updated_at, expires_at, ip_address, user_agent from session where user_id = ${id} order by created_at desc`),
    activity: await mine(sql`select created_at, action, target, severity, ip, user_agent from audit_log where actor_id = ${id} order by created_at desc`),
    authorProfile: (await mine(sql`select slug, display_name, job_title, bio, same_as, expertise, writing_preferences, updated_at from author_profile where user_id = ${id}`))[0] ?? null,
    authorExperiences: await mine(sql`select statement, scope, topics, happened_on, expires_at, approved_at, revoked_at, created_at from author_experience where author_id = ${id} order by created_at`),
    posts: await mine(sql`select id, collection, slug, title, status, published_at, created_at from post where author_id = ${id} order by created_at`),
    comments: await mine(sql`
      select c.id, c.post_id, p.title as post_title, p.collection as post_collection, p.slug as post_slug, c.parent_id, c.body, c.status,
             c.created_at, c.edited_at, c.deleted_at
      from comment c join post p on p.id = c.post_id where c.user_id = ${id} order by c.created_at`),
    commentLikes: await mine(sql`select comment_id, created_at from comment_like where user_id = ${id} order by created_at`),
    commentReports: await mine(sql`select comment_id, reason, note, created_at, resolved_at, resolution from comment_report where user_id = ${id} order by created_at`),
    apiKeys: await mine(sql`select name, prefix, scopes, created_at, last_used_at, expires_at, revoked_at from api_key where user_id = ${id} order by created_at`),
    assistantConnections: await mine(sql`
      select g.client_id, c.client_name, g.scopes, g.resource, g.created_at, g.last_used_at, g.revoked_at
      from seo_mcp_grants g left join seo_mcp_clients c on c.client_id = g.client_id where g.user_id = ${id} order by g.created_at`),
    bookings: await rows(db, sql`
      select uid, status, title, event_type, start_time, end_time, attendee_name, attendee_email, attendee_time_zone, location, notes,
             cancellation_reason, created_at, updated_at
      from cal_booking where lower(attendee_email) = ${email} order by created_at`),
    payments: await rows(db, sql`
      select order_id, payment_id, status, minutes, amount, currency, country, name, email, topic, created_at, paid_at
      from hire_payment where lower(email) = ${email} order by created_at`),
    invoices: await rows(db, sql`
      select number, status, client_name, client_email, client_company, client_address, client_tax_id, currency, items, subtotal,
             tax_label, tax_rate_bp, tax_amount, total, notes, issue_date, due_date, seller, payment_link_url, paid_via, sent_at, paid_at,
             voided_at, created_at
      from invoice where lower(client_email) = ${email} order by created_at`),
    messages: await rows(db, sql`select name, email, subject, message, kind, details, status, created_at from contact_message where lower(email) = ${email} order by created_at`),
    practice: id ? await exportPracticeData(id, { audit: false }) : null,
    privacyRequests: await rows(db, sql`
      select kind, status, requested_by, created_at, completed_at, expires_at from privacy_request
      where email_hash = ${emailHash(email)} ${id ? sql`or user_id = ${id}` : sql``} order by created_at`),
  };
}

export type PersonalData = Awaited<ReturnType<typeof collectPersonalData>>;

/** The value at an INVENTORY export path ("practice.notes"). */
export function exportedAt(data: PersonalData, path: string): unknown {
  return path.split(".").reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), data);
}

/** How many records each exported part holds (what the request row and the audit entry keep: counts, never data). */
export function exportCounts(data: PersonalData): Record<string, number> {
  const out: Record<string, number> = {};
  for (const path of new Set(INVENTORY.map((e) => e.exported).filter((p): p is string => !!p))) {
    const v = exportedAt(data, path);
    out[path] = Array.isArray(v) ? v.length : v ? 1 : 0;
  }
  return out;
}

/**
 * Export a person's data. Records the request (completed at once) and audits it, with counts only. `actor` is the
 * person themselves, or the admin acting for them.
 */
export async function exportPersonalData(subject: Subject, by: { requestedBy: "self" | "admin"; actor: { id: string; label: string } }): Promise<PersonalData> {
  const data = await collectPersonalData(subject);
  const counts = exportCounts(data);
  if (!data.account && Object.values(counts).every((n) => n === 0)) throw new PostError("Nothing is stored about that email address.", 404);
  const db = await getDb();
  const [row] = await db
    .insert(schema.privacyRequest)
    .values({
      kind: "export",
      status: "completed",
      userId: subject.userId,
      email: normalEmail(subject.email),
      emailHash: emailHash(subject.email),
      requestedBy: by.requestedBy,
      actorId: by.actor.id,
      actor: by.requestedBy === "admin" ? by.actor.label : null,
      result: { counts },
      completedAt: new Date(),
    })
    .returning({ id: schema.privacyRequest.id });
  await audit(by.actor, "privacy.export", requestTarget(row!.id), { requestId: row!.id, requestedBy: by.requestedBy, account: !!data.account, counts });
  return data;
}

// --- What an erasure would do ----------------------------------------------------------------------------------

export type KeptRecord = { kind: "invoice" | "payment"; label: string };

export type ErasurePlan = {
  email: string;
  account: { id: string; name: string; role: string } | null;
  /** Why it cannot run now (the last admin, posts still owned, your own account from the admin page). */
  blockers: string[];
  /** Short lines: what is erased and anonymised, with counts where they help. */
  changes: string[];
  kept: KeptRecord[];
  /** Earlier completed erasures of this address (by its keyed hash). */
  previousErasures: string[];
  /** Nothing about this address at all. */
  empty: boolean;
};

async function blockersFor(db: Pick<Db, "select">, user: Pick<UserRow, "id" | "role"> | null, opts: { self: boolean; actorId?: string }): Promise<string[]> {
  if (!user) return [];
  const out: string[] = [];
  if (!opts.self && opts.actorId === user.id) out.push("This is your own account. Delete it from Account settings instead (it is confirmed by email).");
  if (user.role === "admin") {
    const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(schema.user).where(eq(schema.user.role, "admin"));
    if (n <= 1) out.push(`${opts.self ? "Yours is" : "This is"} the only admin account, and the site must always keep one. Make another account an admin first.`);
  }
  const [{ n: posts } = { n: 0 }] = await db.select({ n: count() }).from(schema.post).where(eq(schema.post.authorId, user.id));
  if (posts > 0) {
    out.push(
      opts.self
        ? `You wrote ${plural(posts, "post")}. Ask an admin to reassign or delete ${posts === 1 ? "it" : "them"} first; then the account can be deleted.`
        : `This account wrote ${plural(posts, "post")}. Reassign or delete ${posts === 1 ? "it" : "them"} first (Posts), then erase the account.`,
    );
  }
  return out;
}

async function keptRecords(db: Exec, email: string): Promise<KeptRecord[]> {
  const invoices = await rows<{ number: string | null; status: string; total: number; currency: string; issue_date: string | null }>(
    db,
    sql`select number, status, total, currency, issue_date from invoice where lower(client_email) = ${email} order by created_at`,
  );
  const payments = await rows<{ order_id: string; amount: number; currency: string; status: string; created_at: Date | string }>(
    db,
    sql`select order_id, amount, currency, status, created_at from hire_payment where lower(email) = ${email} order by created_at`,
  );
  return [
    ...invoices.map((i): KeptRecord => ({ kind: "invoice", label: `Invoice ${i.number ?? "(draft, no number yet)"}${i.issue_date ? ` of ${i.issue_date}` : ""}: ${formatMoney(Number(i.total), i.currency)}, ${i.status}` })),
    ...payments.map((p): KeptRecord => ({ kind: "payment", label: `Payment ${p.order_id} of ${new Date(p.created_at).toISOString().slice(0, 10)}: ${formatMoney(Number(p.amount), p.currency)}, ${p.status}` })),
  ];
}

/** What erasing this person would do, for the confirmation page (theirs, or the admin's). Changes nothing. */
export async function erasurePlan(subject: Subject, opts: { self: boolean; actorId?: string }): Promise<ErasurePlan> {
  const db = await getDb();
  const email = normalEmail(subject.email);
  const [u] = subject.userId ? await db.select().from(schema.user).where(eq(schema.user.id, subject.userId)) : [];
  const n = async (query: SQL) => Number((await rows<{ n: number }>(db, query))[0]?.n ?? 0);
  const changes: string[] = [];
  if (u) {
    const practice = await n(sql`select ((select count(*) from practice_submission where user_id = ${u.id}) + (select count(*) from practice_progress where user_id = ${u.id}))::int as n`);
    changes.push(
      "Erased: the account (name, email address, picture, bio, links), its sign-in methods and sessions, API keys and assistant connections.",
      `Erased: ${plural(await n(sql`select count(*)::int as n from comment_like where user_id = ${u.id}`), "comment like")} and ${plural(await n(sql`select count(*)::int as n from comment_report where user_id = ${u.id}`), "comment report")}.`,
    );
    if (practice > 0) changes.push("Erased: all Python practice data (progress, submissions, notes, badges).");
    const comments = await n(sql`select count(*)::int as n from comment where user_id = ${u.id}`);
    if (comments > 0) changes.push(`Anonymised: ${plural(comments, "comment")} stay${comments === 1 ? "s" : ""} so conversations remain readable, signed "Former member".`);
  }
  const messages = await n(sql`select count(*)::int as n from contact_message where lower(email) = ${email}`);
  if (messages > 0) changes.push(`Erased: ${plural(messages, "contact message")} sent from this address.`);
  const bookings = await n(sql`select count(*)::int as n from cal_booking where lower(attendee_email) = ${email}`);
  if (bookings > 0) changes.push(`Anonymised: ${plural(bookings, "booked call")} (the time slot stays; name, email and notes are cleared).`);
  changes.push('Anonymised: the email address and name in the site\'s security log and in records of staff work are replaced with "erased user".');
  const kept = await keptRecords(db, email);
  const previous = await db
    .select({ completedAt: schema.privacyRequest.completedAt })
    .from(schema.privacyRequest)
    .where(and(eq(schema.privacyRequest.emailHash, emailHash(email)), eq(schema.privacyRequest.kind, "erase"), eq(schema.privacyRequest.status, "completed")))
    .orderBy(desc(schema.privacyRequest.completedAt));
  return {
    email,
    account: u ? { id: u.id, name: u.name, role: u.role } : null,
    blockers: await blockersFor(db, u ?? null, opts),
    changes,
    kept,
    previousErasures: previous.map((p) => p.completedAt?.toISOString() ?? "").filter(Boolean),
    empty: !u && messages === 0 && bookings === 0 && kept.length === 0,
  };
}

// --- Erasure, requested by the person --------------------------------------------------------------------------

function requestEmail(siteName: string, email: string, url: string, plan: ErasurePlan): { subject: string; text: string } {
  return {
    subject: `Confirm deleting your ${siteName} account`,
    text: [
      `Someone, we hope you, asked to delete the account ${email} at ${siteUrl()}.`,
      "",
      `To delete it, open this link and press "Delete my account": ${url}`,
      `The link works once, for ${ERASURE_LINK_HOURS} hours. Nothing is deleted until you press the button.`,
      "",
      "What happens:",
      ...plan.changes.map((c) => `- ${c}`),
      plan.kept.length > 0 ? `- Kept for tax and legal reasons: ${plural(plan.kept.length, "invoice or payment record", "invoice and payment records")} addressed to you (listed on the page).` : "",
      "",
      "If you did not ask for this, ignore this email: your account stays as it is. You may want to change your password.",
    ]
      .filter((l, i, all) => l !== "" || all[i - 1] !== "")
      .join("\n"),
  };
}

/**
 * The person asks to delete their account (Account settings). Needs a sign-in within the last hour and working email;
 * sends the signed link and records the request as pending. Replaces an earlier pending link.
 */
export async function requestErasure(user: Pick<SessionUser, "id" | "email" | "sessionCreatedAt">, now = new Date()): Promise<{ email: string; expiresAt: Date }> {
  if (!isFreshSession(user as SessionUser, FRESH_SESSION_SECONDS, now.getTime())) throw new PostError(SIGN_IN_AGAIN, 403);
  if (!(await mailConfigured())) throw new PostError(MAIL_OFF, 409);
  const db = await getDb();
  const [u] = await db.select().from(schema.user).where(eq(schema.user.id, user.id));
  if (!u) throw new PostError("Account not found.", 404);
  const subject = subjectOfUser(u);
  const plan = await erasurePlan(subject, { self: true });
  if (plan.blockers.length) throw new PostError(plan.blockers[0]!, 409);
  const expiresAt = new Date(now.getTime() + ERASURE_LINK_HOURS * 3_600_000);
  await db
    .update(schema.privacyRequest)
    .set({ status: "cancelled", completedAt: now, error: "Replaced by a newer request." })
    .where(and(eq(schema.privacyRequest.userId, u.id), eq(schema.privacyRequest.kind, "erase"), eq(schema.privacyRequest.status, "pending")));
  const [row] = await db
    .insert(schema.privacyRequest)
    .values({ kind: "erase", status: "pending", userId: u.id, email: subject.email, emailHash: emailHash(subject.email), requestedBy: "self", actorId: u.id, actor: null, expiresAt, createdAt: now })
    .returning({ id: schema.privacyRequest.id });
  const id = row!.id;
  const url = `${siteUrl()}/account/delete?token=${signErasureToken(id, u.id, expiresAt)}`;
  const message = requestEmail((await getSettings()).siteName, subject.email, url, plan);
  const sent = await sendMail(subject.email, message.subject, message.text);
  const who = { id: u.id, label: subject.email };
  if (!sent) {
    await db.update(schema.privacyRequest).set({ status: "failed", completedAt: new Date(), error: "The confirmation email could not be sent." }).where(eq(schema.privacyRequest.id, id));
    await audit(who, "privacy.erase_requested", requestTarget(id), { requestId: id, requestedBy: "self", emailSent: false }, { severity: "warning" });
    throw new PostError("The confirmation email could not be sent, so nothing was deleted. Try again later, or ask the site owner.", 502);
  }
  await audit(who, "privacy.erase_requested", requestTarget(id), { requestId: id, requestedBy: "self", emailSent: true, expiresAt: expiresAt.toISOString() });
  return { email: subject.email, expiresAt };
}

export type LinkProblem = "invalid" | "expired" | "used" | "replaced";
export type LinkCheck = { ok: true; requestId: string; plan: ErasurePlan } | { ok: false; reason: LinkProblem };

export const LINK_PROBLEMS: Record<LinkProblem, string> = {
  invalid: "This link is not valid. Open the newest link from the email, or ask for a new one in Account settings.",
  expired: `This link has expired (links work for ${ERASURE_LINK_HOURS} hours). Ask for a new one in Account settings. Nothing was deleted.`,
  used: "This account has already been deleted.",
  replaced: "A newer link was sent for this account. Open the newest email.",
};

/** Whether an emailed link may still delete the account, and what it would do. Changes nothing. */
export async function checkErasureLink(token: unknown, now = new Date()): Promise<LinkCheck> {
  const parsed = parseErasureToken(token);
  if (!parsed) return { ok: false, reason: "invalid" };
  const db = await getDb();
  const [row] = await db.select().from(schema.privacyRequest).where(eq(schema.privacyRequest.id, parsed.requestId));
  // The signature is checked before anything about the request is revealed.
  if (!row || row.kind !== "erase" || row.requestedBy !== "self" || !row.userId || !erasureSignatureValid(parsed, row.userId)) return { ok: false, reason: "invalid" };
  if (!row.expiresAt || Math.floor(row.expiresAt.getTime() / 1000) !== parsed.exp) return { ok: false, reason: "invalid" };
  if (row.status === "completed") return { ok: false, reason: "used" };
  if (row.status === "cancelled") return { ok: false, reason: "replaced" };
  if (row.status !== "pending") return { ok: false, reason: "invalid" };
  if (now.getTime() >= parsed.exp * 1000) return { ok: false, reason: "expired" };
  const [u] = await db.select().from(schema.user).where(eq(schema.user.id, row.userId));
  if (!u) return { ok: false, reason: "used" };
  return { ok: true, requestId: row.id, plan: await erasurePlan(subjectOfUser(u), { self: true }) };
}

/** The person pressed "Delete my account" on the page the emailed link opened. */
export async function confirmErasureLink(token: unknown, now = new Date()): Promise<ErasureOutcome> {
  const check = await checkErasureLink(token, now);
  if (!check.ok) throw new PostError(LINK_PROBLEMS[check.reason], check.reason === "invalid" ? 400 : 410);
  if (check.plan.blockers.length) throw new PostError(check.plan.blockers[0]!, 409);
  const subject = { userId: check.plan.account!.id, email: check.plan.email };
  return runErasure({ requestId: check.requestId, subject, requestedBy: "self", actor: { id: null, label: ERASED_LABEL }, self: true }, now);
}

// --- Erasure, run by an admin ----------------------------------------------------------------------------------

/**
 * An admin erases a person's data on their behalf (Admin → Privacy requests). Needs a recent sign-in and the address
 * typed again; refuses their own account (Account settings is for that), the last admin and an account with posts.
 */
export async function adminErase(admin: SessionUser, rawEmail: unknown, confirmation: unknown, now = new Date()): Promise<ErasureOutcome> {
  if (admin.role !== "admin" || admin.demo) throw new PostError("Only admins can erase personal data.", 403);
  if (!isFreshSession(admin, FRESH_SESSION_SECONDS, now.getTime())) throw new PostError(ADMIN_SIGN_IN_AGAIN, 403);
  const { subject } = await subjectFor(rawEmail);
  if (typeof confirmation !== "string" || normalEmail(confirmation) !== subject.email) throw new PostError("Type the email address exactly as shown to confirm the erasure.");
  const plan = await erasurePlan(subject, { self: false, actorId: admin.id });
  if (plan.blockers.length) throw new PostError(plan.blockers[0]!, 409);
  if (plan.empty) throw new PostError("Nothing is stored about that email address.", 404);
  const db = await getDb();
  const [row] = await db
    .insert(schema.privacyRequest)
    .values({ kind: "erase", status: "pending", userId: subject.userId, email: subject.email, emailHash: emailHash(subject.email), requestedBy: "admin", actorId: admin.id, actor: admin.email, createdAt: now })
    .returning({ id: schema.privacyRequest.id });
  const actor = { id: admin.id, label: admin.email };
  await audit(actor, "privacy.erase_requested", requestTarget(row!.id), { requestId: row!.id, requestedBy: "admin" });
  try {
    return await runErasure({ requestId: row!.id, subject, requestedBy: "admin", actor, self: false, actorId: admin.id }, now);
  } catch (error) {
    await db
      .update(schema.privacyRequest)
      .set({ status: "failed", completedAt: new Date(), error: error instanceof PostError ? error.message : "The erasure failed; nothing was changed." })
      .where(eq(schema.privacyRequest.id, row!.id));
    throw error;
  }
}

// --- The erasure itself ------------------------------------------------------------------------------------------

export type ErasureOutcome = { requestId: string; userId: string | null; counts: Record<string, number>; kept: KeptRecord[]; account: boolean; confirmationEmailSent: boolean };

type EraseInput = { requestId: string; subject: Subject; requestedBy: "self" | "admin"; actor: { id: string | null; label: string }; self: boolean; actorId?: string };

const BOOKING_TITLE = "Booking (attendee erased)";

/** Postgres regex source matching the address as JSON writes it, in any letter case. */
const jsonEmailPattern = (email: string) => JSON.stringify(email).slice(1, -1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function runErasure(input: EraseInput, now: Date): Promise<ErasureOutcome> {
  const db = await getDb();
  const email = normalEmail(input.subject.email);
  const hash = emailHash(email);
  let account: UserRow | undefined;
  let hadProfile = false;
  const { counts, kept } = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${ERASE_LOCK_ID})`);
    const [u] = input.subject.userId ? await tx.select().from(schema.user).where(eq(schema.user.id, input.subject.userId)) : [];
    account = u;
    // Checked again inside the lock: two erasures cannot each think the other admin is still there.
    const blockers = await blockersFor(tx, u ?? null, { self: input.self, actorId: input.actorId });
    if (blockers.length) throw new PostError(blockers[0]!, 409);
    const kept = await keptRecords(tx, email);
    const counts: Record<string, number> = {};
    const changed = async (key: string, statement: SQL) => {
      counts[key] = Number((await rows<{ n: number }>(tx, sql`with d as (${statement} returning 1) select count(*)::int as n from d`))[0]?.n ?? 0);
    };
    if (u) {
      hadProfile = (await rows(tx, sql`select 1 from author_profile where user_id = ${u.id}`)).length > 0;
      await changed("commentsAnonymised", sql`update comment set user_id = null, client_key = null where user_id = ${u.id}`);
      await changed("resetLinksDeleted", sql`delete from verification where value = ${u.id}`);
      await changed("securityLogAnonymised", sql`update audit_log set actor_id = null, actor = ${ERASED_LABEL} where actor_id = ${u.id}`);
      // D-354: the publishing record keeps what happened; who acted becomes "erased user" (its trigger allows only that).
      await tx.execute(sql`update seo_publication_audit set actor_id = null, actor = ${ERASED_LABEL} where actor_id = ${u.id}`);
      for (const [key, table] of [["commentLikesDeleted", "comment_like"], ["commentReportsDeleted", "comment_report"], ["practiceSubmissionsDeleted", "practice_submission"], ["apiKeysDeleted", "api_key"]] as const) {
        counts[key] = Number((await rows<{ n: number }>(tx, sql`select count(*)::int as n from ${sql.identifier(table)} where user_id = ${u.id}`))[0]?.n ?? 0);
      }
      // Everything else hangs off the account: deleted with it, or unlinked (ON DELETE SET NULL); see the inventory.
      await tx.delete(schema.user).where(eq(schema.user.id, u.id));
      counts.accountDeleted = 1;
    }
    await changed("messagesDeleted", sql`delete from contact_message where lower(email) = ${email}`);
    await changed(
      "bookingsAnonymised",
      sql`update cal_booking set attendee_name = null, attendee_email = null, attendee_time_zone = null, notes = null, location = null,
            cancellation_reason = null, title = ${BOOKING_TITLE}, updated_at = now() where lower(attendee_email) = ${email}`,
    );
    await changed("reportDeliveriesAnonymised", sql`update seo_report_deliveries set recipient = ${ERASED_LABEL} where lower(recipient) = ${email}`);
    // The security log keeps its entries: the address and the account id in them go.
    await tx.execute(sql`update audit_log set target = ${ERASED_LABEL} where lower(target) = ${email}${u ? sql` or target = ${u.id}` : sql``}`);
    const pattern = jsonEmailPattern(email);
    await tx.execute(sql`update audit_log set detail = regexp_replace(detail::text, ${pattern}, ${ERASED_LABEL}, 'gi')::jsonb where detail::text ~* ${pattern}`);
    // D-383: the publishing record's trigger allows only this address to become "erased user" (migration 0110).
    await tx.execute(sql`select set_config('moks.erased_address', ${email}, true)`);
    await tx.execute(sql`update seo_publication_audit set detail = regexp_replace(detail::text, ${pattern}, ${ERASED_LABEL}, 'gi')::jsonb where detail::text ~* ${pattern}`);
    // Who did what on the site's own records (created_by, decided_by, actor…): the address or account id is replaced.
    let attribution = 0;
    for (const t of await readCatalog(tx)) {
      const linked = new Set(t.foreignKeys.flatMap((f) => f.columns));
      for (const c of t.columns) {
        if (c.type !== "text" || linked.has(c.name) || !ATTRIBUTION_COLUMN.test(c.name)) continue;
        const col = sql.identifier(c.name);
        const r = await rows<{ n: number }>(
          tx,
          sql`with d as (update ${sql.identifier(t.name)} set ${col} = ${ERASED_LABEL} where lower(${col}) = ${email}${u ? sql` or ${col} = ${u.id}` : sql``} returning 1) select count(*)::int as n from d`,
        );
        attribution += Number(r[0]?.n ?? 0);
      }
    }
    counts.attributionsAnonymised = attribution;
    // The record of requests keeps no address once it is erased (the keyed hash stays).
    await tx
      .update(schema.privacyRequest)
      .set({ email: null })
      .where(u ? or(eq(schema.privacyRequest.emailHash, hash), eq(schema.privacyRequest.userId, u.id)) : eq(schema.privacyRequest.emailHash, hash));
    await tx
      .update(schema.privacyRequest)
      .set({ status: "cancelled", completedAt: now, error: "Replaced by the erasure that completed." })
      .where(
        and(
          eq(schema.privacyRequest.kind, "erase"),
          eq(schema.privacyRequest.status, "pending"),
          ne(schema.privacyRequest.id, input.requestId),
          u ? or(eq(schema.privacyRequest.emailHash, hash), eq(schema.privacyRequest.userId, u.id)) : eq(schema.privacyRequest.emailHash, hash),
        ),
      );
    const result = { counts, kept: { invoices: kept.filter((k) => k.kind === "invoice").length, payments: kept.filter((k) => k.kind === "payment").length } };
    await tx.update(schema.privacyRequest).set({ status: "completed", completedAt: now, result, error: null }).where(eq(schema.privacyRequest.id, input.requestId));
    await audit(input.actor, "privacy.erase_completed", requestTarget(input.requestId), { requestId: input.requestId, requestedBy: input.requestedBy, account: !!u, ...result }, { db: tx });
    return { counts, kept };
  });

  // After the commit: things outside this database.
  const erased = account as UserRow | undefined;
  if (erased) {
    try {
      await endSessions(erased.id);
    } catch (err) {
      log.warn("privacy: ending sessions after erasure failed", { err });
    }
    await deleteOwnAvatar(erased.id, erased.image);
    if (hadProfile) invalidateContent();
  }
  let confirmationEmailSent = false;
  if (await mailConfigured()) {
    const siteName = (await getSettings()).siteName;
    confirmationEmailSent = await sendMail(email, `Your ${siteName} ${erased ? "account has been deleted" : "data has been erased"}`, doneEmail(siteName, email, !!erased, counts, kept, now));
    if (confirmationEmailSent) {
      await db.update(schema.privacyRequest).set({ result: sql`${schema.privacyRequest.result} || '{"confirmationEmailSent": true}'::jsonb` }).where(eq(schema.privacyRequest.id, input.requestId));
    }
  }
  return { requestId: input.requestId, userId: erased?.id ?? null, counts, kept, account: !!erased, confirmationEmailSent };
}

function doneEmail(siteName: string, email: string, account: boolean, counts: Record<string, number>, kept: KeptRecord[], now: Date): string {
  return [
    account
      ? `The ${siteName} account ${email} was deleted on ${now.toISOString().slice(0, 10)}, as you asked.`
      : `The personal data ${siteName} kept under ${email} was erased on ${now.toISOString().slice(0, 10)}, as you asked.`,
    "",
    ...(account ? ["- Your account, profile, sign-in methods, sessions, likes, reports, API keys and Python practice data are deleted."] : []),
    ...(counts.commentsAnonymised ? [`- ${plural(counts.commentsAnonymised, "comment")} stay${counts.commentsAnonymised === 1 ? "s" : ""} so conversations remain readable, signed "Former member".`] : []),
    ...(counts.messagesDeleted ? [`- ${plural(counts.messagesDeleted, "message")} you sent through the site ${counts.messagesDeleted === 1 ? "is" : "are"} deleted.`] : []),
    ...(counts.bookingsAnonymised ? [`- Your name, email and notes are removed from ${plural(counts.bookingsAnonymised, "booked call")}.`] : []),
    ...(kept.length
      ? ["", "Kept for tax and legal reasons (these records must stay as they were issued):", ...kept.map((k) => `- ${k.label}`)]
      : []),
    "",
    "Backups made before today still hold the old data until they are replaced; it is erased again if one is ever restored.",
  ].join("\n");
}

// --- For the account pages ------------------------------------------------------------------------------------

/** The person's erasure link that is still waiting to be opened, if any (Account settings says so). */
export async function pendingErasure(userId: string, now = new Date()): Promise<{ expiresAt: Date } | null> {
  const db = await getDb();
  const r = schema.privacyRequest;
  const [row] = await db
    .select({ expiresAt: r.expiresAt })
    .from(r)
    .where(and(eq(r.userId, userId), eq(r.kind, "erase"), eq(r.status, "pending"), eq(r.requestedBy, "self")))
    .orderBy(desc(r.createdAt))
    .limit(1);
  return row?.expiresAt && row.expiresAt.getTime() > now.getTime() ? { expiresAt: row.expiresAt } : null;
}

/** What a completed self-service erasure did, for the page it ends on (counts only: no personal data). */
export async function completedErasure(requestId: unknown): Promise<{ counts: Record<string, number>; kept: { invoices?: number; payments?: number }; completedAt: Date | null } | null> {
  if (typeof requestId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(requestId)) return null;
  const db = await getDb();
  const r = schema.privacyRequest;
  const [row] = await db.select().from(r).where(and(eq(r.id, requestId), eq(r.kind, "erase"), eq(r.status, "completed"), eq(r.requestedBy, "self")));
  if (!row) return null;
  return { counts: (row.result.counts ?? {}) as Record<string, number>, kept: (row.result.kept ?? {}) as { invoices?: number; payments?: number }, completedAt: row.completedAt };
}

// --- The admin's list ----------------------------------------------------------------------------------------------

export type PrivacyRequestView = {
  id: string;
  kind: "export" | "erase";
  status: "pending" | "expired" | "completed" | "cancelled" | "failed";
  person: string;
  requestedBy: string;
  createdAt: Date;
  completedAt: Date | null;
  summary: string;
  /** A completed erasure whose account exists again (a backup from before it was restored): erase again. */
  backAfterRestore: boolean;
};

function summaryOf(kind: string, result: Record<string, unknown>, error: string | null): string {
  if (error) return error;
  if (kind === "export") {
    const counts = (result.counts ?? {}) as Record<string, number>;
    const total = Object.values(counts).reduce((a, b) => a + (Number(b) || 0), 0);
    return `${plural(total, "record")} in ${plural(Object.values(counts).filter((n) => Number(n) > 0).length, "part")}`;
  }
  const counts = (result.counts ?? {}) as Record<string, number>;
  const kept = (result.kept ?? {}) as { invoices?: number; payments?: number };
  const parts = [
    counts.accountDeleted ? "account deleted" : null,
    counts.commentsAnonymised ? `${plural(counts.commentsAnonymised, "comment")} anonymised` : null,
    counts.messagesDeleted ? `${plural(counts.messagesDeleted, "message")} deleted` : null,
    counts.bookingsAnonymised ? `${plural(counts.bookingsAnonymised, "booking")} anonymised` : null,
    kept.invoices || kept.payments ? `kept ${plural(kept.invoices ?? 0, "invoice")}, ${plural(kept.payments ?? 0, "payment")}` : null,
  ].filter(Boolean);
  return parts.join(" · ");
}

export async function listPrivacyRequests(limit = 200, now = new Date()): Promise<PrivacyRequestView[]> {
  const db = await getDb();
  const r = schema.privacyRequest;
  const list = await db
    .select({ row: r, currentEmail: schema.user.email })
    .from(r)
    .leftJoin(schema.user, eq(schema.user.id, r.userId))
    .orderBy(desc(r.createdAt))
    .limit(limit);
  return list.map(({ row, currentEmail }) => {
    const expired = row.status === "pending" && !!row.expiresAt && row.expiresAt.getTime() <= now.getTime();
    const erasedDone = row.kind === "erase" && row.status === "completed";
    const back = erasedDone && !!currentEmail;
    return {
      id: row.id,
      kind: row.kind,
      status: expired ? "expired" : row.status,
      person: row.email ?? (back ? currentEmail! : erasedDone || !currentEmail ? "Erased (address removed)" : currentEmail),
      requestedBy: row.requestedBy === "self" ? "The person" : `Admin ${row.actor ?? ""}`.trim(),
      createdAt: row.createdAt,
      completedAt: row.completedAt,
      summary: row.status === "pending" && !expired ? "Waiting for the person to open the emailed link" : summaryOf(row.kind, row.result, expired ? "The emailed link expired; nothing was deleted." : row.error),
      backAfterRestore: back,
    };
  });
}
