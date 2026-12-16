import { createHash, randomUUID } from "node:crypto";
import {
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
  type FileEntry,
} from "@zip.js/zip.js";
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { Actor } from "@/lib/posts";
import { seal } from "@/lib/secrets";
import { freshDb } from "./db-helpers";
import { fakeBuckets } from "./fake-backup-store";

/**
 * Recovery rehearsal (Phase 15): the site is lost, not damaged. A full backup is made from a small site, then
 * everything but the archive is thrown away: a new, empty database (migrations only) and an empty bucket that holds
 * nothing but the archive and its sidecar, as after losing the cluster and the media bucket. The archive is restored
 * there through the same job handler the admin page uses, and the result is checked against the archive itself:
 * - every table's row count equals the count its manifest recorded (the restore's own audit entries aside);
 * - every restored file's SHA-256, read back from the bucket, equals its line in checksums/SHA256SUMS, and every file
 *   the archive lists is back.
 * The production archive is encrypted with a key derived from SETTINGS_ENCRYPTION_KEY, which only the cluster holds,
 * so the same rehearsal on the real archive is an owner step (docs/BACKUPS.md, "Recovery rehearsal").
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "user-agent": "vitest" }),
}));

const fake = fakeBuckets();
vi.mock("@/lib/backup/store", async (orig) => ({
  ...(await orig<typeof import("@/lib/backup/store")>()),
  backupStore: async (b: string) => fake.store(b || "media"),
  mediaStore: async () => fake.store("media"),
}));
vi.mock("@/lib/storage", async (orig) => ({
  ...(await orig<typeof import("@/lib/storage")>()),
  storageReady: async () => true,
}));

const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.from("rehearsal-jpeg-bytes"),
  Buffer.from([0xff, 0xd9]),
]);
const PDF = Buffer.from("%PDF-1.4 rehearsal invoice");

async function seed(db: Db) {
  const postA = randomUUID();
  const postB = randomUUID();
  const comment = randomUUID();
  const m1 = randomUUID();
  const m2 = randomUUID();
  const files = {
    [`jithendar/www/media/images/2026/12/${m1}.png`]: {
      body: PNG,
      type: "image/png",
    },
    [`jithendar/www/media/images/2026/12/${m2}.jpg`]: {
      body: JPEG,
      type: "image/jpeg",
    },
    [`jithendar/www/media/documents/2026/12/${randomUUID()}.pdf`]: {
      body: PDF,
      type: "application/pdf",
    },
    "jithendar/www/site-images/images/logo.png": {
      body: PNG,
      type: "image/png",
    },
  };
  const [k1, k2] = Object.keys(files);
  await db.insert(schema.user).values([
    { id: admin.id, name: "Admin", email: admin.label, role: "admin" },
    {
      id: "author-1",
      name: "Author",
      email: "author@example.com",
      role: "author",
    },
    {
      id: "reader-1",
      name: "Reader",
      email: "reader@example.com",
      role: "user",
    },
  ]);
  await db.insert(schema.account).values([
    {
      id: "acc-admin",
      accountId: admin.id,
      providerId: "credential",
      userId: admin.id,
      password: "scrypt$hash",
    },
    {
      id: "acc-author",
      accountId: "author-1",
      providerId: "credential",
      userId: "author-1",
      password: "scrypt$hash2",
    },
  ]);
  await db.execute(
    sql`insert into category (slug, label, intro) values ('devops', 'DevOps', 'Pipelines'), ('python', 'Python', 'Snakes')`,
  );
  await db.insert(schema.post).values([
    {
      id: postA,
      collection: "blog",
      slug: "first",
      title: "First post",
      description: "d",
      category: "devops",
      contentType: "mdx",
      body: "# Hello",
      status: "published",
      authorId: "author-1",
    },
    {
      id: postB,
      collection: "blog",
      slug: "second",
      title: "Second post",
      description: "d",
      category: "python",
      contentType: "mdx",
      body: "Body two",
      status: "draft",
      authorId: admin.id,
    },
  ]);
  await db.insert(schema.page).values({
    slug: "about",
    title: "About",
    description: "About me",
    body: "About text",
  });
  await db.insert(schema.comment).values([
    {
      id: comment,
      postId: postA,
      userId: "reader-1",
      body: "Nice post",
      status: "approved",
    },
    {
      postId: postA,
      userId: "author-1",
      body: "Thanks",
      status: "approved",
      parentId: comment,
      rootId: comment,
    },
  ]);
  await db.insert(schema.media).values([
    {
      id: m1,
      filename: "cover.png",
      contentType: "image/png",
      storageKey: k1!,
      sizeBytes: PNG.length,
      uploadedBy: "author-1",
    },
    {
      id: m2,
      filename: "photo.jpg",
      contentType: "image/jpeg",
      storageKey: k2!,
      sizeBytes: JPEG.length,
      uploadedBy: "author-1",
    },
  ]);
  await db.insert(schema.setting).values({
    key: "integrations",
    value: {
      gemini: {
        enabled: true,
        model: "gemini-x",
        apiKey: seal("gemini-key"),
      },
    },
  });
  await db
    .insert(schema.auditLog)
    .values({ actor: admin.label, action: "post.publish", target: postA });
  const media = fake.store("media");
  for (const [key, f] of Object.entries(files))
    await media.put(key, f.body, f.type, "public, max-age=31536000, immutable");
  return files;
}

async function configure() {
  const { saveDestination, saveGeneral } = await import("@/lib/backups");
  await saveGeneral(admin, {
    schedule: "off",
    hourUtc: "21",
    retention: "5",
    encrypt: "on",
  });
  await saveDestination(admin, { enabled: true, bucket: "" });
}

async function work() {
  const { runDueJobs } = await import("@/lib/jobs");
  const { backupJobHandler, BACKUP_JOB } = await import("@/lib/backup/service");
  for (let i = 0; i < 5; i++) {
    const r = await runDueJobs(
      { [BACKUP_JOB]: backupJobHandler },
      new Date(Date.now() + i * 3_600_000),
      1,
      { kinds: [BACKUP_JOB] },
    );
    if (!r.done && !r.retried && !r.failed) break;
  }
}

async function run(db: Db, id: string) {
  const [r] = await db
    .select()
    .from(schema.backupRun)
    .where(eq(schema.backupRun.id, id));
  return r!;
}

/** The manifest and SHA256SUMS of a stored archive, read with the server key like a restore does. */
async function readArchive(key: string) {
  const { serverBackupPassword } = await import("@/lib/backups");
  const reader = new ZipReader(
    new Uint8ArrayReader(new Uint8Array(fake.bucket("media").get(key)!.body)),
  );
  const entries = (await reader.getEntries()) as FileEntry[];
  const text = async (suffix: string) => {
    const e = entries.find((x) => x.filename.endsWith(`/${suffix}`))!;
    return Buffer.from(
      await e.getData(new Uint8ArrayWriter(), {
        password: e.encrypted ? serverBackupPassword() : undefined,
      }),
    ).toString("utf8");
  };
  const manifest = JSON.parse(await text("manifest.json")) as {
    database: { perTable: { name: string; rows: number }[] };
  };
  const sums = (await text("checksums/SHA256SUMS"))
    .trim()
    .split("\n")
    .map((l) => ({ sha256: l.slice(0, 64), rel: l.slice(66) }));
  await reader.close();
  return { manifest, sums };
}

/** Tables a restore writes to itself (its own audit entries, its run, its job): their counts are expected to grow. */
const WRITTEN_BY_RESTORE = new Set(["audit_log", "backup_run", "job"]);

afterEach(() => setDbForTests(undefined));

/**
 * Steps 1-3 of the rehearsal: a full backup of a small site, the site lost (a new database with migrations only, a
 * bucket with nothing but the archive), and a restore through the same job the admin page starts.
 */
async function rehearse() {
    fake.buckets.clear();
    fake.uploads.clear();
    // 1. The site as it was.
    let db = await freshDb();
    const files = await seed(db);
    await configure();
    const { requestBackup, requestRestore } =
      await import("@/lib/backup/service");
    const made = await run(
      db,
      (
        await requestBackup("full", "manual", {
          actor: admin,
          label: admin.label,
        })
      ).id,
    );
    await work();
    const backup = await run(db, made.id);
    expect(backup.error).toBeNull();
    expect(backup.status).toBe("completed");
    const name = backup.filename!;
    const archiveKey = `jithendar/backups/${name}`;
    const archive = fake.bucket("media").get(archiveKey)!;
    const sidecar = fake.bucket("media").get(`${archiveKey}.json`)!;
    expect(createHash("sha256").update(archive.body).digest("hex")).toBe(
      backup.sha256,
    );

    // 2. The site is lost: a new database with migrations only, a bucket with nothing but the archive.
    fake.buckets.clear();
    fake.bucket("media").set(archiveKey, archive);
    fake.bucket("media").set(`${archiveKey}.json`, sidecar);
    db = await freshDb();
    expect(await db.select().from(schema.post)).toHaveLength(0);
    await configure();

    // 3. Restore through the same job the admin page starts.
    const r = await requestRestore(admin, name, {
      components: { database: true, uploads: true },
      allowUnsigned: false,
      confirmation: "RESTORE",
    });
    await work();
    const restore = await run(db, r.id);
    expect(restore.error).toBeNull();
    expect(restore.status).toBe("completed");
    const result = (
      restore.detail as {
        result: { signed: boolean; verification: { ok: boolean } };
      }
    ).result;
    expect(result.signed).toBe(true);
    expect(result.verification.ok).toBe(true);

    return { db, name, archiveKey, archive, files };
}

describe("recovery rehearsal: restore a full backup into an empty database and an empty bucket", () => {
  it("brings back every row the manifest counted and every file with the checksum the archive recorded", async () => {
    const { db, archiveKey, files } = await rehearse();

    // 4. Rows: every table the manifest counted has that many rows again.
    const { manifest, sums } = await readArchive(archiveKey);
    const mismatches: string[] = [];
    for (const t of manifest.database.perTable) {
      const [{ n } = { n: 0 }] = rowsOf<{ n: number }>(
        await db.execute(
          sql`select count(*)::int as n from ${sql.identifier(t.name)}`,
        ),
      );
      if (WRITTEN_BY_RESTORE.has(t.name) ? n < t.rows : n !== t.rows)
        mismatches.push(`${t.name}: manifest ${t.rows}, restored ${n}`);
    }
    expect(manifest.database.perTable.length).toBeGreaterThan(20);
    expect(mismatches).toEqual([]);
    expect(
      manifest.database.perTable.find((t) => t.name === "post")!.rows,
    ).toBe(2);

    // 5. Files: every file the archive lists is back in the bucket with the checksum SHA256SUMS recorded.
    const uploads = sums.filter((s) => s.rel.startsWith("uploads/"));
    expect(uploads.map((s) => s.rel.slice("uploads/".length)).sort()).toEqual(
      Object.keys(files).sort(),
    );
    for (const s of uploads) {
      const restored = fake.bucket("media").get(s.rel.slice("uploads/".length));
      expect(restored, s.rel).toBeDefined();
      expect(
        createHash("sha256").update(restored!.body).digest("hex"),
        s.rel,
      ).toBe(s.sha256);
    }
    for (const [key, f] of Object.entries(files))
      expect(fake.bucket("media").get(key)!.contentType, key).toBe(f.type);
  });

  it("the rehearsal report (KAN-185) passes on the restored site and names every missing file, changed file and lost row", async () => {
    const { db, name, archive, files } = await rehearse();
    const {
      compareRehearsal,
      countRestoredRows,
      hashRestoredFiles,
      readPlainArchive,
      readRestoreRun,
      renderRehearsalMarkdown,
      uploadSums,
    } = await import("@/lib/backup/rehearsal-report");

    // The owner's input: the plain copy (what Admin → Backups → Download gives), the database and the bucket.
    await expect(
      readPlainArchive(new Blob([new Uint8Array(archive.body)])),
    ).rejects.toThrow(/encrypted/);
    const plain = await readPlainArchive(
      new Blob([new Uint8Array(await plainCopy(archive.body))]),
    );
    expect(plain.problems).toEqual([]);
    expect(plain.manifest.name).toBe(name);
    const query = async <T,>(text: string) =>
      rowsOf<T>(await db.execute(sql.raw(text)));
    const report = async (
      allowGrowth: { table: string; reason: string }[] = [],
    ) => {
      const tables = plain.manifest.database!.perTable.map((t) => t.name);
      const { files: hashes, extraFiles } = await hashRestoredFiles(
        fake.store("media"),
        [...uploadSums(plain.sums).keys()],
      );
      return compareRehearsal({
        archive: plain,
        rows: await countRestoredRows(query, tables),
        files: hashes,
        extraFiles,
        restore: await readRestoreRun(query, name),
        allowGrowth,
        rehearsalStartedAt: null,
        now: new Date(),
      });
    };

    // 1. The restored site: everything matches, only the restore's own tables grew.
    const good = await report();
    expect(good.problems).toEqual([]);
    expect(good.ok).toBe(true);
    expect(good.restore).toMatchObject({
      status: "completed",
      signed: true,
      verificationOk: true,
    });
    expect(good.tableSummary.failed).toBe(0);
    expect(good.tableSummary.total).toBeGreaterThan(20);
    expect(
      good.tables
        .filter((t) => t.status !== "match")
        .every((t) => t.status === "grew-expected"),
    ).toBe(true);
    expect(good.files).toMatchObject({
      expected: Object.keys(files).length,
      matched: Object.keys(files).length,
      missing: [],
      different: [],
    });
    expect(good.rto.restoreJobSeconds).not.toBeNull();
    expect(good.rpo.archiveAgeAtRestoreSeconds).not.toBeNull();
    expect(renderRehearsalMarkdown(good)).toContain("PASSED");
    expect(good.archive.entriesChecked).toBe(plain.sums.size);

    // 2. A missing upload, a changed upload and a lost row are each named.
    const [gone, changed] = Object.keys(files);
    const media = fake.bucket("media");
    media.delete(gone!);
    const o = media.get(changed!)!;
    media.set(changed!, { ...o, body: Buffer.concat([o.body, Buffer.from("x")]) });
    await db.execute(sql`delete from comment where parent_id is not null`);
    const bad = await report();
    expect(bad.ok).toBe(false);
    expect(bad.files.missing).toEqual([gone]);
    expect(bad.files.different).toEqual([changed]);
    expect(bad.tables.find((t) => t.name === "comment")).toMatchObject({
      expected: 2,
      restored: 1,
      status: "fewer",
    });
    expect(renderRehearsalMarkdown(bad)).toContain("FAILED");

    // 3. A row the rehearsal site added itself fails unless the owner declares it, with a reason.
    await db.execute(
      sql`insert into category (slug, label, intro) values ('rehearsal', 'Rehearsal', 'Added after the restore')`,
    );
    expect(
      (await report()).tables.find((t) => t.name === "category")!.status,
    ).toBe("more");
    const declared = await report([
      { table: "category", reason: "added by hand after the restore" },
    ]);
    expect(declared.tables.find((t) => t.name === "category")).toMatchObject({
      status: "grew-declared",
      note: "added by hand after the restore",
    });
  });
});

/** The plain copy the download route gives: every entry decrypted with the server key, same names, no encryption. */
async function plainCopy(body: Buffer): Promise<Uint8Array> {
  const { serverBackupPassword } = await import("@/lib/backups");
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(body)));
  const out = new Uint8ArrayWriter();
  const writer = new ZipWriter(out);
  for (const e of (await reader.getEntries()) as FileEntry[]) {
    if (e.directory) continue;
    const data = await e.getData(new Uint8ArrayWriter(), {
      password: e.encrypted ? serverBackupPassword() : undefined,
    });
    await writer.add(e.filename, new Uint8ArrayReader(data));
  }
  await reader.close();
  await writer.close();
  return out.getData();
}
