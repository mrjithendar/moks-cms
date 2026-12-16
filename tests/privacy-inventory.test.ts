import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setDbForTests, type Db } from "@/db";
import { readCatalog } from "@/lib/backup/catalog";
import { INVENTORY, inventoryEntry, isPersonColumn } from "@/lib/privacy/inventory";
import { freshDb } from "./db-helpers";

/**
 * The personal-data inventory (src/lib/privacy/inventory.ts, D-139) against the schema every migration builds: a table
 * that gains a column tying a row to a person (an account id, an email address, a foreign key to the user table) fails
 * here until it is classified: exported or not, and erased, anonymised or kept. What an erasure really does with each
 * table is tested in tests/privacy.test.ts.
 */
let db: Db;
beforeEach(async () => {
  db = await freshDb();
});
afterEach(() => setDbForTests(undefined));

/** Columns with a foreign key to "user" whose ON DELETE differs from the treatment, because the erasure handles them first. */
const HANDLED_BEFORE_DELETE: Record<string, string> = {
  "comment.user_id": "ON DELETE CASCADE (Admin → Users → Delete still removes comments); an erasure sets user_id to null first",
  "author_experience.approved_by": "ON DELETE SET NULL: another author's experience the person approved stays (D-388); their own rows go with author_id",
  "author_experience.revoked_by": "ON DELETE SET NULL, as approved_by",
  "author_experience.created_by": "ON DELETE SET NULL, as approved_by",
};

describe("the personal-data inventory", () => {
  it("classifies every column that ties a row to a person", async () => {
    const missing: string[] = [];
    for (const t of await readCatalog(db)) {
      const toUser = new Set(t.foreignKeys.filter((f) => f.refTable === "user").flatMap((f) => f.columns));
      for (const c of t.columns) {
        if (!isPersonColumn(c.name, toUser.has(c.name))) continue;
        if (!inventoryEntry(t.name)?.columns.includes(c.name)) missing.push(`${t.name}.${c.name}`);
      }
    }
    expect(missing, "Add these to INVENTORY in src/lib/privacy/inventory.ts (exported? erased, anonymised or kept?) and to docs/PRIVACY.md").toEqual([]);
  });

  it("names only tables and columns that exist, each table once", async () => {
    const tables = new Map((await readCatalog(db)).map((t) => [t.name, new Set(t.columns.map((c) => c.name))]));
    const names = INVENTORY.map((e) => e.table);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
    const unknown = INVENTORY.flatMap((e) => (tables.has(e.table) ? e.columns.filter((c) => !tables.get(e.table)!.has(c)).map((c) => `${e.table}.${c}`) : [e.table]));
    expect(unknown).toEqual([]);
    for (const e of INVENTORY) expect(e.note.length, e.table).toBeGreaterThan(20);
  });

  it("agrees with what deleting the account does to each table (the foreign keys' ON DELETE)", async () => {
    const wrong: string[] = [];
    for (const t of await readCatalog(db)) {
      for (const f of t.foreignKeys.filter((x) => x.refTable === "user")) {
        const col = `${t.name}.${f.columns[0]}`;
        if (HANDLED_BEFORE_DELETE[col]) continue;
        const e = inventoryEntry(t.name)!;
        // erased: deleted with the account; anonymised: unlinked (SET NULL); kept: the account cannot go while rows point at it.
        const expected = e.erasure === "erased" ? ["c"] : e.erasure === "anonymised" ? ["n"] : ["r", "a"];
        if (!expected.includes(f.onDelete)) wrong.push(`${col}: ${e.erasure} but ON DELETE ${f.onDelete}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("is listed in docs/PRIVACY.md, table by table", () => {
    const doc = readFileSync(path.resolve(import.meta.dirname, "../docs/PRIVACY.md"), "utf8");
    const missing = INVENTORY.filter((e) => !new RegExp(`\\|\\s*\`${e.table}\`\\s*\\|`).test(doc)).map((e) => e.table);
    expect(missing, "Add a row for each to the inventory table in docs/PRIVACY.md").toEqual([]);
  });
});
