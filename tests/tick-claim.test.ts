import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { claimRound } from "@/lib/tick-claim";
import { freshDb } from "./db-helpers";

describe("claimRound (Phase 02, G-RUN-6)", () => {
  it("gives a round to one replica only, and the next round after the interval", async () => {
    const db = await freshDb();
    const first = await Promise.all([claimRound(db, "test_round", 25), claimRound(db, "test_round", 25), claimRound(db, "test_round", 25)]);
    expect(first.filter((v) => v !== null)).toEqual([{}]);
    expect(await claimRound(db, "test_round", 25)).toBeNull();
    await db.execute(sql`update setting set updated_at = now() - interval '26 seconds' where key = 'test_round'`);
    expect(await claimRound(db, "test_round", 25)).toEqual({});
  });

  it("returns the value stored on the row, so a job can keep its state there", async () => {
    const db = await freshDb();
    await db.execute(sql`insert into setting (key, value, updated_at) values ('test_state', '{"keys":["a"]}'::jsonb, now() - interval '1 minute')`);
    expect(await claimRound(db, "test_state", 25)).toEqual({ keys: ["a"] });
    expect(await claimRound(db, "test_state", 25)).toBeNull();
  });
});
