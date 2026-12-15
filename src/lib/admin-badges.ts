import { count, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { reviewCount } from "@/lib/admin-bar-server";
import { moderationCounts } from "@/lib/comments";

/**
 * The admin menu's badge numbers (app/admin/layout.tsx): comments waiting or reported, new contact messages and
 * drafts ready for review. The layout draws them on every admin page and on every page the browser preloads, so they
 * are counted once for every request in BADGES_FRESH_MS per process instead of four database queries each time:
 * a badge may trail a change by a few seconds, the page it links to always counts again. Concurrent requests share
 * one count.
 */
export const BADGES_FRESH_MS = 10_000;

export type AdminBadges = { comments: { pending: number; reported: number }; unreadMessages: number; review: number };
type Counter = () => Promise<AdminBadges>;

const g = globalThis as unknown as { __adminBadges?: { value: AdminBadges; at: number } | null; __adminBadgesLoading?: Promise<AdminBadges> | null };

async function countBadges(): Promise<AdminBadges> {
  const db = await getDb();
  const [comments, [unread], review] = await Promise.all([
    moderationCounts(),
    db.select({ n: count() }).from(schema.contactMessage).where(eq(schema.contactMessage.status, "new")),
    reviewCount(db),
  ]);
  return { comments, unreadMessages: Number(unread?.n ?? 0), review };
}

export async function adminBadges(opts: { counter?: Counter; now?: () => number } = {}): Promise<AdminBadges> {
  const now = opts.now ?? Date.now;
  const kept = g.__adminBadges;
  if (kept && now() - kept.at < BADGES_FRESH_MS) return kept.value;
  if (!g.__adminBadgesLoading) {
    g.__adminBadgesLoading = (opts.counter ?? countBadges)()
      .then((value) => {
        g.__adminBadges = { value, at: now() };
        return value;
      })
      .finally(() => {
        g.__adminBadgesLoading = null;
      });
  }
  return g.__adminBadgesLoading;
}

/** Tests: forget the kept numbers. */
export function clearAdminBadges() {
  g.__adminBadges = null;
  g.__adminBadgesLoading = null;
}
