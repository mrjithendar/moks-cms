"use server";

import { revalidatePath } from "next/cache";
import { DEMO_READ_ONLY_MESSAGE } from "@/lib/demo";
import { currentRequestId, reportError, withReference } from "@/lib/http-errors";
import { PostError } from "@/lib/posts";
import { adminErase, ADMIN_SIGN_IN_AGAIN, erasurePlan, subjectFor, type ErasurePlan, type KeptRecord } from "@/lib/privacy/service";
import { getSessionUser, type SessionUser } from "@/lib/session";

type Failure = { ok: false; error: string; reauth?: boolean };
export type PreviewResult = { ok: true; plan: ErasurePlan } | Failure;
export type EraseResult = { ok: true; message: string; kept: KeptRecord[] } | Failure;

/** The signed-in admin, or why not (a demo account is "demo" on every action: read-only). */
async function admin(): Promise<SessionUser | Failure> {
  const user = await getSessionUser();
  if (!user) return { ok: false, error: "Your session has expired. Sign in again." };
  if (user.demo) return { ok: false, error: DEMO_READ_ONLY_MESSAGE };
  if (user.role !== "admin") return { ok: false, error: "Only admins can do this." };
  return user;
}

async function failure(error: unknown, what: string): Promise<Failure> {
  if (error instanceof PostError) return { ok: false, error: error.message, reauth: error.message === ADMIN_SIGN_IN_AGAIN };
  const ref = reportError(`${what} failed`, error, { requestId: await currentRequestId() });
  return { ok: false, error: withReference("Something went wrong, and nothing was changed.", ref) };
}

/** Step 1 of an admin erasure: what it would do for this address (changes nothing). */
export async function previewErasureAction(email: string): Promise<PreviewResult> {
  const user = await admin();
  if ("ok" in user) return user;
  try {
    const { subject } = await subjectFor(email);
    return { ok: true, plan: await erasurePlan(subject, { self: false, actorId: user.id }) };
  } catch (error) {
    return failure(error, "privacy erasure preview");
  }
}

/** Step 2: erase, with the address typed again as the confirmation (and a recent sign-in, checked by adminErase). */
export async function eraseAction(email: string, confirmation: string): Promise<EraseResult> {
  const user = await admin();
  if ("ok" in user) return user;
  try {
    const outcome = await adminErase(user, email, confirmation);
    revalidatePath("/admin/privacy");
    revalidatePath("/admin/users");
    const message = outcome.account ? "The account and its personal data were erased." : "The personal data filed under that address was erased.";
    return { ok: true, message: `${message}${outcome.confirmationEmailSent ? " A confirmation was emailed to the person." : " No confirmation email was sent (email is not set up, or sending failed)."}`, kept: outcome.kept };
  } catch (error) {
    return failure(error, "privacy erasure");
  }
}
