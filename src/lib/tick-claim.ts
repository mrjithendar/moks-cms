import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { rowsOf } from "@/db/rows";

/**
 * Claim one round of a periodic job that must run on one web replica at a time (each replica's worker loop calls it).
 * The `setting` row `key` is created on the first claim; after that only a replica that comes `everySeconds` or more
 * after the last claim gets it (a conditional update, so two replicas never both win). Returns the row's stored value
 * when this replica has the round (`{}` on the first claim), null when another replica had it within the interval.
 *
 * Used by the LiteLLM spend check (D-345), the stuck-item alert and the preparation-time drafts (Phase 02, G-RUN-6).
 */
export async function claimRound(db: Db, key: string, everySeconds: number): Promise<unknown> {
  const rows = rowsOf<{ value: unknown }>(
    await db.execute(sql`
      insert into setting (key, value, updated_at) values (${key}, '{}'::jsonb, now())
      on conflict (key) do update set updated_at = now()
      where setting.updated_at < now() - make_interval(secs => ${everySeconds})
      returning value`),
  );
  return rows[0] ? (rows[0].value ?? {}) : null;
}

/**
 * A short lock on one piece of work (Phase 01 follow-up, G-RUN-6): true when this replica took `key`, false when another
 * replica holds it. The same conditional insert as claimRound, so two replicas never both win; a holder that died is
 * overtaken after `staleSeconds`. Call releaseClaim when the work is done, so the next tick can take it at once.
 */
export async function claimWork(db: Db, key: string, staleSeconds: number): Promise<boolean> {
  return (await claimRound(db, key, staleSeconds)) !== null;
}

/** Drops a claimWork lock. */
export async function releaseClaim(db: Db, key: string): Promise<void> {
  await db.execute(sql`delete from setting where key = ${key}`);
}
