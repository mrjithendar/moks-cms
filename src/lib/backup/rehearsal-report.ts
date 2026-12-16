import { createHash } from "node:crypto";
import { BlobReader, ZipReader, type Entry, type FileEntry } from "@zip.js/zip.js";
import { EXCLUDED_OBJECT_PREFIXES, SITE_OBJECT_ROOT, TABLE_NAME, parseArchiveName, parseSums, type Manifest } from "./format";
import type { ObjectStore } from "./store";

/**
 * Recovery rehearsal report (KAN-185, D-384): after the owner restores a real archive into the throwaway namespace
 * `restore-rehearsal` (docs/BACKUPS.md, "Recovery rehearsal"), this compares what came back with what the archive
 * says it holds, and writes the evidence: every table's row count against `manifest.json`, every restored file's
 * SHA-256 (read back from the rehearsal bucket) against `checksums/SHA256SUMS`, the restore job's own record (signed,
 * verified, error), the restore time (RTO) and the archive's age when it was restored (RPO).
 *
 * Read only, by construction: the database is read in one READ ONLY transaction and the bucket is only listed and
 * read (the store type below has no write methods). The archive is the plain copy the rehearsal site lets an admin
 * download, so this needs no key. The comparison (`compareRehearsal`) is pure and unit-tested; the readers take a
 * query function and a store so the same code runs against PGlite and the in-memory bucket in tests and against
 * PostgreSQL and MinIO from `scripts/restore-rehearsal-report.ts`.
 */

/** Tables a restore writes to itself (its own audit entries, its run, its job): their counts may only grow. */
export const WRITTEN_BY_RESTORE = ["audit_log", "backup_run", "job"] as const;

export type RehearsalManifest = Pick<Manifest, "name" | "createdAt" | "completedAt" | "database" | "uploads" | "checksums">;

/** What the plain copy of the archive holds, and anything wrong with the copy itself. */
export type PlainArchive = {
  root: string;
  manifest: RehearsalManifest;
  sums: Map<string, string>;
  /** Entries hashed against SHA256SUMS. */
  checkedEntries: number;
  problems: string[];
};

/** The restore job of this archive, as `backup_run` in the rehearsal database recorded it. */
export type RestoreRunFacts = {
  id: string;
  status: string;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
  signed: boolean | null;
  verificationOk: boolean | null;
  /** Tables the restore reported it did not restore, with the reason (this version has no such table, never restored). */
  notRestored: { table: string; reason: string }[];
};

export type GrowthAllowance = { table: string; reason: string };

export type RehearsalInput = {
  archive: PlainArchive;
  /** Row count per table the manifest counted; null when the table does not exist in the rehearsal database. */
  rows: Map<string, number | null>;
  /** SHA-256 of each restored file by bucket key; null when the file is not in the bucket. */
  files: Map<string, string | null>;
  /** Keys under the site root in the rehearsal bucket that the archive does not list (backups and tmp aside). */
  extraFiles: string[];
  restore: RestoreRunFacts | null;
  /** Tables the owner declared may grow during the rehearsal (a background job wrote to them), each with a reason. */
  allowGrowth?: GrowthAllowance[];
  /** When the owner started the rehearsal (namespace created), for the end-to-end recovery time. */
  rehearsalStartedAt?: string | null;
  now: Date;
};

export type TableStatus = "match" | "grew-expected" | "grew-declared" | "not-restored-by-design" | "missing" | "fewer" | "more";
export type TableResult = { name: string; expected: number; restored: number | null; status: TableStatus; note?: string };

export type RehearsalReport = {
  ok: boolean;
  generatedAt: string;
  archive: { name: string; createdAt: string; snapshotAt: string; entriesChecked: number };
  restore: RestoreRunFacts | null;
  tables: TableResult[];
  tableSummary: { total: number; match: number; allowedDifferences: number; failed: number; expectedRows: number; restoredRows: number };
  files: { expected: number; matched: number; missing: string[]; different: string[]; extra: string[] };
  /** Recovery time: the restore job's own duration and, when the start is given, from the start of the rehearsal. */
  rto: { restoreJobSeconds: number | null; endToEndSeconds: number | null };
  /** Recovery point: how old the archive's database snapshot was when the restore started. */
  rpo: { archiveAgeAtRestoreSeconds: number | null };
  problems: string[];
  notes: string[];
};

const seconds = (from: string | null | undefined, to: string | null | undefined) => {
  if (!from || !to) return null;
  const a = Date.parse(from);
  const b = Date.parse(to);
  return Number.isNaN(a) || Number.isNaN(b) || b < a ? null : Math.round((b - a) / 1000);
};

/** "uploads/<bucket key>" lines of SHA256SUMS: the files a full backup holds. */
export function uploadSums(sums: Map<string, string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [rel, sha] of sums) if (rel.startsWith("uploads/")) out.set(rel.slice("uploads/".length), sha);
  return out;
}

/** Why a restore failed, in words an owner can act on: a wrong key is the usual cause on a new deployment. */
function restoreProblem(r: RestoreRunFacts): string | null {
  if (r.status !== "completed") {
    const wrongKey = /decrypt|another SETTINGS_ENCRYPTION_KEY|signature|not signed/i.test(r.error ?? "");
    return `The restore of this archive did not complete (status ${r.status}${r.error ? `: ${r.error}` : ""}).${wrongKey ? " This usually means the rehearsal namespace has a different SETTINGS_ENCRYPTION_KEY from the site that made the archive: copy production's key again (step 1)." : ""}`;
  }
  if (r.signed === false)
    return "The restore ran as unsigned: the rehearsal's SETTINGS_ENCRYPTION_KEY did not sign this archive (wrong key), so no staff role came back. Copy production's key again and restore again.";
  if (r.verificationOk === false) return "The restore completed but its verification of the archive did not pass.";
  return null;
}

/** The comparison itself: pure, so every rule is unit-tested. */
export function compareRehearsal(input: RehearsalInput): RehearsalReport {
  const { archive, restore } = input;
  const m = archive.manifest;
  const problems = [...archive.problems];
  const notes: string[] = [];

  // Restore job.
  if (!restore) problems.push(`No restore of ${m.name} is recorded in this database's backup_run: restore it here first (step 4), or check that the report reads the rehearsal database.`);
  else {
    const p = restoreProblem(restore);
    if (p) problems.push(p);
  }

  // Tables.
  const notRestored = new Map((restore?.notRestored ?? []).map((t) => [t.table, t.reason]));
  const declared = new Map((input.allowGrowth ?? []).map((g) => [g.table, g.reason]));
  const written = new Set<string>(WRITTEN_BY_RESTORE);
  const tables: TableResult[] = [];
  for (const t of m.database?.perTable ?? []) {
    const restored = input.rows.has(t.name) ? input.rows.get(t.name)! : null;
    const base = { name: t.name, expected: t.rows, restored };
    if (notRestored.has(t.name)) {
      tables.push({ ...base, status: "not-restored-by-design", note: notRestored.get(t.name) });
      continue;
    }
    if (restored === null) {
      tables.push({ ...base, status: "missing", note: "the table is not in the rehearsal database" });
      continue;
    }
    if (restored === t.rows) {
      tables.push({ ...base, status: "match" });
      continue;
    }
    if (restored < t.rows) {
      tables.push({ ...base, status: "fewer", note: `${t.rows - restored} row(s) did not come back` });
      continue;
    }
    if (written.has(t.name)) tables.push({ ...base, status: "grew-expected", note: "the restore writes here itself" });
    else if (t.name === "user" && restored === t.rows + 1) tables.push({ ...base, status: "grew-expected", note: "the setup admin, whose email matched no archived admin" });
    else if (declared.has(t.name)) tables.push({ ...base, status: "grew-declared", note: declared.get(t.name) });
    else tables.push({ ...base, status: "more", note: `${restored - t.rows} row(s) more than the archive holds` });
  }
  const failedTables = tables.filter((t) => t.status === "missing" || t.status === "fewer" || t.status === "more");
  for (const t of failedTables) problems.push(`Table ${t.name}: archive ${t.expected}, restored ${t.restored ?? "missing"} (${t.note}).`);
  for (const t of tables) if (t.status === "grew-declared") notes.push(`Table ${t.name} grew by ${t.restored! - t.expected}; declared by the owner: ${t.note}.`);
  for (const t of tables) if (t.status === "not-restored-by-design") notes.push(`Table ${t.name} was not restored: ${t.note}.`);
  if (m.database && tables.length === 0) problems.push("The manifest counts no table: this is not a database backup.");
  for (const g of declared.keys()) if (!tables.some((t) => t.name === g)) notes.push(`Declared table ${g} is not in the archive; the allowance was not used.`);

  // Files.
  const expected = uploadSums(archive.sums);
  const missing: string[] = [];
  const different: string[] = [];
  let matched = 0;
  for (const [key, sha] of expected) {
    const got = input.files.has(key) ? input.files.get(key)! : null;
    if (got === null) missing.push(key);
    else if (got !== sha) different.push(key);
    else matched++;
  }
  if (missing.length) problems.push(`${missing.length} file(s) the archive lists are not in the rehearsal bucket (first: ${missing[0]}).`);
  if (different.length) problems.push(`${different.length} restored file(s) differ from their SHA-256 in the archive (first: ${different[0]}).`);
  if (input.extraFiles.length) notes.push(`${input.extraFiles.length} file(s) in the rehearsal bucket are not in the archive (written by the rehearsal site, not by the restore): not a failure.`);
  if (m.uploads && m.uploads.files !== expected.size) problems.push(`The manifest counts ${m.uploads.files} upload(s) but SHA256SUMS lists ${expected.size}.`);

  const snapshotAt = m.database?.snapshotAt ?? m.createdAt;
  const report: RehearsalReport = {
    ok: problems.length === 0,
    generatedAt: input.now.toISOString(),
    archive: { name: m.name, createdAt: m.createdAt, snapshotAt, entriesChecked: archive.checkedEntries },
    restore,
    tables,
    tableSummary: {
      total: tables.length,
      match: tables.filter((t) => t.status === "match").length,
      allowedDifferences: tables.filter((t) => t.status === "grew-expected" || t.status === "grew-declared" || t.status === "not-restored-by-design").length,
      failed: failedTables.length,
      expectedRows: tables.reduce((n, t) => n + t.expected, 0),
      restoredRows: tables.reduce((n, t) => n + (t.restored ?? 0), 0),
    },
    files: { expected: expected.size, matched, missing, different, extra: input.extraFiles },
    rto: { restoreJobSeconds: seconds(restore?.startedAt, restore?.finishedAt), endToEndSeconds: seconds(input.rehearsalStartedAt, restore?.finishedAt) },
    rpo: { archiveAgeAtRestoreSeconds: seconds(snapshotAt, restore?.startedAt) },
    problems,
    notes,
  };
  return report;
}

const duration = (s: number | null) => (s === null ? "not known" : s < 120 ? `${s} s` : s < 7200 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);

/** The report as Markdown, to paste into production-readiness-report.md §8 and attach to Jira. */
export function renderRehearsalMarkdown(r: RehearsalReport): string {
  const lines = [
    `# Recovery rehearsal report: ${r.ok ? "PASSED" : "FAILED"}`,
    "",
    `- Archive: \`${r.archive.name}\` (created ${r.archive.createdAt}, database snapshot ${r.archive.snapshotAt}); ${r.archive.entriesChecked} entries of the plain copy checked against SHA256SUMS.`,
    `- Restore job: ${r.restore ? `${r.restore.status}, signed ${r.restore.signed ?? "unknown"}, verified ${r.restore.verificationOk ?? "unknown"}, started ${r.restore.startedAt}, finished ${r.restore.finishedAt ?? "-"}` : "none recorded"}.`,
    `- Tables: ${r.tableSummary.match} of ${r.tableSummary.total} match, ${r.tableSummary.allowedDifferences} allowed differences, ${r.tableSummary.failed} failed (${r.tableSummary.expectedRows} rows in the archive, ${r.tableSummary.restoredRows} in the rehearsal database).`,
    `- Files: ${r.files.matched} of ${r.files.expected} match their SHA-256; ${r.files.missing.length} missing, ${r.files.different.length} different, ${r.files.extra.length} extra.`,
    `- RTO: restore job ${duration(r.rto.restoreJobSeconds)}; end to end ${duration(r.rto.endToEndSeconds)}.`,
    `- RPO: the archive was ${duration(r.rpo.archiveAgeAtRestoreSeconds)} old when the restore started (worst case in production: the backup interval).`,
    `- Generated ${r.generatedAt} by scripts/restore-rehearsal-report.ts (read only).`,
    "",
  ];
  if (r.problems.length) lines.push("## Problems", "", ...r.problems.map((p) => `- ${p}`), "");
  if (r.notes.length) lines.push("## Notes", "", ...r.notes.map((n) => `- ${n}`), "");
  const odd = r.tables.filter((t) => t.status !== "match");
  if (odd.length) lines.push("## Tables that are not an exact match", "", "| Table | Archive | Restored | Status | Why |", "|---|---:|---:|---|---|", ...odd.map((t) => `| ${t.name} | ${t.expected} | ${t.restored ?? "missing"} | ${t.status} | ${t.note ?? ""} |`), "");
  for (const [title, keys] of [["Missing files", r.files.missing], ["Different files", r.files.different]] as const)
    if (keys.length) lines.push(`## ${title}`, "", ...keys.slice(0, 50).map((k) => `- \`${k}\``), ...(keys.length > 50 ? [`- … and ${keys.length - 50} more (see the JSON report)`] : []), "");
  return lines.join("\n");
}

// --- Readers ------------------------------------------------------------------------------------------------

const isFileEntry = (e: Entry): e is FileEntry => !e.directory;

async function entrySha256(e: FileEntry): Promise<string> {
  const h = createHash("sha256");
  await e.getData(new WritableStream<Uint8Array>({ write: (chunk) => void h.update(chunk) }), { checkSignature: true });
  return h.digest("hex");
}

async function entryText(e: FileEntry, maxBytes: number): Promise<string> {
  if (e.uncompressedSize > maxBytes) throw new Error(`${e.filename} is larger than ${maxBytes} bytes`);
  const parts: Uint8Array[] = [];
  await e.getData(new WritableStream<Uint8Array>({ write: (chunk) => void parts.push(chunk) }), { checkSignature: true });
  return Buffer.concat(parts).toString("utf8");
}

/**
 * The plain copy of an archive (Admin → Backups → Download on the rehearsal site): its manifest and SHA256SUMS, and
 * every entry SHA256SUMS lists hashed again, so a damaged download is reported rather than compared. An encrypted
 * archive is refused: download the plain copy from the rehearsal site, which holds the key.
 */
export async function readPlainArchive(blob: Blob): Promise<PlainArchive> {
  const reader = new ZipReader(new BlobReader(blob));
  try {
    const entries = (await reader.getEntries()).filter(isFileEntry);
    const manifestEntry = entries.find((e) => /^[^/]+\/manifest\.json$/.test(e.filename));
    if (!manifestEntry) throw new Error("This zip has no <name>/manifest.json: it is not a site backup (format 2).");
    if (entries.some((e) => e.encrypted)) throw new Error("This archive is encrypted. Download the plain copy from the rehearsal site (Admin → Backups → the archive → Download) and pass that file.");
    const root = manifestEntry.filename.slice(0, -"/manifest.json".length);
    const byRel = new Map(entries.filter((e) => e.filename.startsWith(`${root}/`)).map((e) => [e.filename.slice(root.length + 1), e]));
    const manifest = JSON.parse(await entryText(manifestEntry, 64 * 1024 * 1024)) as RehearsalManifest;
    const problems: string[] = [];
    const sumsEntry = byRel.get("checksums/SHA256SUMS");
    if (!sumsEntry) throw new Error("The archive has no checksums/SHA256SUMS.");
    const sumsText = await entryText(sumsEntry, 256 * 1024 * 1024);
    const sums = parseSums(sumsText);
    if (!sums) throw new Error("checksums/SHA256SUMS is not in sha256sum format.");
    if (manifest.checksums?.sha256 && createHash("sha256").update(sumsText).digest("hex") !== manifest.checksums.sha256)
      problems.push("checksums/SHA256SUMS does not match the checksum the manifest records for it.");
    let checkedEntries = 0;
    for (const [rel, sha] of sums) {
      const e = byRel.get(rel);
      if (!e) {
        problems.push(`The plain copy has no ${rel}, which SHA256SUMS lists.`);
        continue;
      }
      if ((await entrySha256(e)) !== sha) problems.push(`The plain copy's ${rel} does not match SHA256SUMS (a damaged download?).`);
      checkedEntries++;
    }
    return { root, manifest, sums, checkedEntries, problems };
  } finally {
    await reader.close();
  }
}

/** Runs one SQL statement and returns its rows. The script wraps every call in one READ ONLY transaction. */
export type ReadQuery = <T>(text: string) => Promise<T[]>;

/** Row count of every table the manifest counted, or null when the table does not exist. */
export async function countRestoredRows(query: ReadQuery, tables: string[]): Promise<Map<string, number | null>> {
  const present = new Set(
    (await query<{ name: string }>("select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'")).map((r) => r.name),
  );
  const out = new Map<string, number | null>();
  for (const t of tables) {
    // Names come from the archive's manifest: only plain identifiers are ever put into the SQL text.
    if (!TABLE_NAME.test(t) || !present.has(t)) {
      out.set(t, null);
      continue;
    }
    const [r] = await query<{ n: number | string }>(`select count(*)::bigint as n from "${t}"`);
    out.set(t, Number(r?.n ?? 0));
  }
  return out;
}

/** The newest restore of `archiveName` recorded in backup_run, or null. */
export async function readRestoreRun(query: ReadQuery, archiveName: string): Promise<RestoreRunFacts | null> {
  // The name is put into the SQL text, so only a real backup name (letters, digits, dashes, a date) is accepted.
  if (!parseArchiveName(archiveName) || !/^[A-Za-z0-9._-]+$/.test(archiveName)) throw new Error(`${archiveName} is not a backup archive name`);
  const [r] = await query<{ id: string; status: string; error: string | null; started_at: string | Date; finished_at: string | Date | null; detail: unknown }>(
    `select id, status, error, started_at, finished_at, detail from backup_run where operation = 'restore' and filename = '${archiveName}' order by started_at desc limit 1`,
  );
  if (!r) return null;
  const iso = (v: string | Date | null) => (v === null ? null : new Date(v).toISOString());
  const detail = (typeof r.detail === "string" ? JSON.parse(r.detail) : r.detail) as {
    result?: { signed?: boolean; verification?: { ok?: boolean }; database?: { notRestored?: { table: string; reason: string }[] } };
  } | null;
  const result = detail?.result;
  return {
    id: r.id,
    status: r.status,
    error: r.error,
    startedAt: iso(r.started_at)!,
    finishedAt: iso(r.finished_at),
    signed: typeof result?.signed === "boolean" ? result.signed : null,
    verificationOk: typeof result?.verification?.ok === "boolean" ? result.verification.ok : null,
    notRestored: Array.isArray(result?.database?.notRestored) ? result.database.notRestored : [],
  };
}

/** Only what the report may do with the rehearsal bucket: list and read. */
export type ReadOnlyStore = Pick<ObjectStore, "list" | "read">;

/**
 * SHA-256 of every file the archive lists, read back from the bucket, and the keys under the site root it does not
 * list (backups and tmp aside). `concurrency` files are read at a time.
 */
export async function hashRestoredFiles(store: ReadOnlyStore, keys: string[], concurrency = 8): Promise<{ files: Map<string, string | null>; extraFiles: string[] }> {
  const files = new Map<string, string | null>();
  let next = 0;
  const worker = async () => {
    while (next < keys.length) {
      const key = keys[next++]!;
      const r = await store.read(key);
      if (!r) {
        files.set(key, null);
        continue;
      }
      const h = createHash("sha256");
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        h.update(value);
      }
      files.set(key, h.digest("hex"));
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, keys.length)) }, worker));
  const listed = new Set(keys);
  const extraFiles = (await store.list(SITE_OBJECT_ROOT))
    .map((o) => o.key)
    .filter((k) => !listed.has(k) && !EXCLUDED_OBJECT_PREFIXES.some((p) => k.startsWith(p)))
    .sort();
  return { files, extraFiles };
}
