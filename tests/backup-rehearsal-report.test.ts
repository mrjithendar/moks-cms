import { describe, expect, it } from "vitest";
import { compareRehearsal, renderRehearsalMarkdown, type PlainArchive, type RehearsalInput, type RestoreRunFacts } from "@/lib/backup/rehearsal-report";
import { refusedEndpoint } from "../scripts/restore-rehearsal-report";

/**
 * KAN-185 (D-384): the comparison behind scripts/restore-rehearsal-report.ts, on fixtures. The same code runs against
 * a real restore in tests/backup-recovery-rehearsal.test.ts.
 */

const NAME = "jithendar-com-backup-2026-12-16-054642-full.zip";
const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);

function archive(over: Partial<PlainArchive> = {}): PlainArchive {
  return {
    root: NAME.replace(/\.zip$/, ""),
    manifest: {
      name: NAME,
      createdAt: "2026-12-16T05:46:42.000Z",
      completedAt: "2026-12-16T06:02:00.000Z",
      database: {
        type: "postgresql",
        serverVersion: "17",
        export: "",
        snapshotAt: "2026-12-16T05:47:00.000Z",
        tables: 5,
        rows: 0,
        bytes: 0,
        secretsRedacted: 0,
        excludedTables: [],
        perTable: [
          { name: "post", rows: 136, policy: "replace", bytes: 0, secretsRedacted: 0, omittedColumns: [] },
          { name: "media", rows: 2, policy: "replace", bytes: 0, secretsRedacted: 0, omittedColumns: [] },
          { name: "audit_log", rows: 900, policy: "append", bytes: 0, secretsRedacted: 0, omittedColumns: [] },
          { name: "user", rows: 3, policy: "merge", bytes: 0, secretsRedacted: 0, omittedColumns: [] },
          { name: "seo_old_table", rows: 7, policy: "replace", bytes: 0, secretsRedacted: 0, omittedColumns: [] },
        ],
      },
      uploads: { files: 2, bytes: 10, root: "jithendar/", excludedPrefixes: [], referencedMissing: 0 },
      checksums: { algorithm: "sha256", file: "checksums/SHA256SUMS", sha256: "", entries: 3 },
    },
    sums: new Map([
      ["database/tables/post.jsonl", C],
      ["uploads/jithendar/www/media/a.png", A],
      ["uploads/jithendar/www/media/b.jpg", B],
    ]),
    checkedEntries: 3,
    problems: [],
    ...over,
  };
}

const restore = (over: Partial<RestoreRunFacts> = {}): RestoreRunFacts => ({
  id: "r1",
  status: "completed",
  error: null,
  startedAt: "2026-12-20T05:10:00.000Z",
  finishedAt: "2026-12-20T05:31:30.000Z",
  signed: true,
  verificationOk: true,
  notRestored: [{ table: "seo_old_table", reason: "this version of the site has no such table" }],
  ...over,
});

function input(over: Partial<RehearsalInput> = {}): RehearsalInput {
  return {
    archive: archive(),
    rows: new Map<string, number | null>([
      ["post", 136],
      ["media", 2],
      ["audit_log", 905],
      ["user", 3],
      ["seo_old_table", null],
    ]),
    files: new Map([
      ["jithendar/www/media/a.png", A],
      ["jithendar/www/media/b.jpg", B],
    ]),
    extraFiles: [],
    restore: restore(),
    rehearsalStartedAt: "2026-12-20T05:00:00.000Z",
    now: new Date("2026-12-20T06:00:00.000Z"),
    ...over,
  };
}

const rows = (o: Record<string, number | null>) => new Map<string, number | null>(Object.entries({ post: 136, media: 2, audit_log: 905, user: 3, seo_old_table: null, ...o }));

describe("compareRehearsal (KAN-185)", () => {
  it("passes when every table and file matches, with the restore's own growth and by-design skips allowed", () => {
    const r = compareRehearsal(input());
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.tableSummary).toMatchObject({ total: 5, match: 3, allowedDifferences: 2, failed: 0 });
    expect(r.tables.find((t) => t.name === "audit_log")!.status).toBe("grew-expected");
    expect(r.tables.find((t) => t.name === "seo_old_table")!.status).toBe("not-restored-by-design");
    expect(r.files).toEqual({ expected: 2, matched: 2, missing: [], different: [], extra: [] });
    // RTO: the job ran 21.5 min; end to end from 05:00. RPO: the snapshot was 4 days less 37 min old.
    expect(r.rto).toEqual({ restoreJobSeconds: 1290, endToEndSeconds: 1890 });
    expect(r.rpo.archiveAgeAtRestoreSeconds).toBe(4 * 86400 - 37 * 60);
    expect(renderRehearsalMarkdown(r)).toMatch(/^# Recovery rehearsal report: PASSED/);
  });

  it("fails on a missing upload and names it", () => {
    const r = compareRehearsal(input({ files: new Map([["jithendar/www/media/a.png", A], ["jithendar/www/media/b.jpg", null]]) }));
    expect(r.ok).toBe(false);
    expect(r.files.missing).toEqual(["jithendar/www/media/b.jpg"]);
    expect(r.problems.join(" ")).toMatch(/1 file\(s\) the archive lists are not in the rehearsal bucket \(first: jithendar\/www\/media\/b\.jpg\)/);
    expect(renderRehearsalMarkdown(r)).toContain("## Missing files");
  });

  it("fails on a file whose SHA-256 differs", () => {
    const r = compareRehearsal(input({ files: new Map([["jithendar/www/media/a.png", B], ["jithendar/www/media/b.jpg", B]]) }));
    expect(r.ok).toBe(false);
    expect(r.files.different).toEqual(["jithendar/www/media/a.png"]);
  });

  it("only lets audit_log, backup_run and job grow; fewer rows always fail", () => {
    expect(compareRehearsal(input({ rows: rows({ audit_log: 899 }) })).tables.find((t) => t.name === "audit_log")!.status).toBe("fewer");
    const more = compareRehearsal(input({ rows: rows({ post: 137 }) }));
    expect(more.ok).toBe(false);
    expect(more.tables.find((t) => t.name === "post")).toMatchObject({ status: "more", note: "1 row(s) more than the archive holds" });
    const fewer = compareRehearsal(input({ rows: rows({ post: 130 }) }));
    expect(fewer.problems).toContain("Table post: archive 136, restored 130 (6 row(s) did not come back).");
  });

  it("allows one extra user (the setup admin) but not two", () => {
    expect(compareRehearsal(input({ rows: rows({ user: 4 }) })).ok).toBe(true);
    expect(compareRehearsal(input({ rows: rows({ user: 5 }) })).ok).toBe(false);
  });

  it("accepts growth the owner declared, with the reason in the report, and still fails fewer rows there", () => {
    const allowGrowth = [{ table: "media", reason: "the site wrote its default images at start-up" }];
    const r = compareRehearsal(input({ rows: rows({ media: 5 }), allowGrowth }));
    expect(r.ok).toBe(true);
    expect(r.notes).toContain("Table media grew by 3; declared by the owner: the site wrote its default images at start-up.");
    expect(compareRehearsal(input({ rows: rows({ media: 1 }), allowGrowth })).ok).toBe(false);
  });

  it("fails a table missing from the rehearsal database unless the restore said it skips it", () => {
    const r = compareRehearsal(input({ rows: rows({ media: null }) }));
    expect(r.tables.find((t) => t.name === "media")!.status).toBe("missing");
    expect(r.ok).toBe(false);
  });

  it("explains a wrong key: a restore refused because the archive is encrypted with another key", () => {
    const r = compareRehearsal(
      input({
        restore: restore({
          status: "failed",
          error: "Not restored: the archive failed verification (the archive is encrypted with a key this site does not have (another SETTINGS_ENCRYPTION_KEY)).",
          signed: null,
          verificationOk: null,
        }),
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toMatch(/did not complete \(status failed: Not restored/);
    expect(r.problems[0]).toMatch(/different SETTINGS_ENCRYPTION_KEY .* copy production's key again/);
  });

  it("fails an unsigned restore (wrong key that still opened an unencrypted archive) and a failed verification", () => {
    expect(compareRehearsal(input({ restore: restore({ signed: false }) })).problems[0]).toMatch(/ran as unsigned/);
    expect(compareRehearsal(input({ restore: restore({ verificationOk: false }) })).ok).toBe(false);
  });

  it("fails when no restore of the archive is recorded (the wrong database, or not restored yet)", () => {
    const r = compareRehearsal(input({ restore: null }));
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toMatch(/No restore of jithendar-com-backup-2026-12-16-054642-full\.zip is recorded/);
    expect(r.rto).toEqual({ restoreJobSeconds: null, endToEndSeconds: null });
  });

  it("carries problems found in the plain copy and a manifest whose upload count disagrees with SHA256SUMS", () => {
    const damaged = archive({ problems: ["The plain copy's uploads/x does not match SHA256SUMS (a damaged download?)."] });
    expect(compareRehearsal(input({ archive: damaged })).ok).toBe(false);
    const a = archive();
    a.manifest = { ...a.manifest, uploads: { ...a.manifest.uploads!, files: 3 } };
    expect(compareRehearsal(input({ archive: a })).problems).toContain("The manifest counts 3 upload(s) but SHA256SUMS lists 2.");
  });

  it("notes files the rehearsal site wrote itself without failing", () => {
    const r = compareRehearsal(input({ extraFiles: ["jithendar/www/site-images/images/og.png"] }));
    expect(r.ok).toBe(true);
    expect(r.notes.join(" ")).toMatch(/1 file\(s\) in the rehearsal bucket are not in the archive/);
  });
});

describe("restore-rehearsal-report script guard", () => {
  it("refuses production's cloud storage endpoints and accepts the rehearsal MinIO", () => {
    expect(refusedEndpoint("https://abc123.r2.cloudflarestorage.com")).toMatch(/where production lives/);
    expect(refusedEndpoint("https://s3.us-east-1.amazonaws.com")).toMatch(/where production lives/);
    expect(refusedEndpoint("not a url")).toMatch(/is not a URL/);
    expect(refusedEndpoint("http://localhost:9000")).toBeNull();
    expect(refusedEndpoint("http://minio.restore-rehearsal.svc:9000")).toBeNull();
  });
});
