/**
 * Recovery rehearsal report (KAN-185, D-384): run after restoring a real archive into the throwaway namespace
 * `restore-rehearsal` (docs/BACKUPS.md, "Recovery rehearsal", steps 4-5). It compares the rehearsal database and
 * bucket with the archive and writes report.json and report.md. It changes nothing anywhere:
 * - the database is read in one REPEATABLE READ, READ ONLY transaction (PostgreSQL refuses any write in it);
 * - the bucket is only listed and read (GET), never written;
 * - the archive is the plain copy downloaded from the rehearsal site, read from local disk.
 *
 *   kubectl -n restore-rehearsal port-forward pod/postgres 5432:5432 &
 *   kubectl -n restore-rehearsal port-forward pod/minio 9000:9000 &
 *   REHEARSAL_S3_ACCESS_KEY_ID=rehearsal REHEARSAL_S3_SECRET_ACCESS_KEY="$MINIOPW" \
 *   npx tsx scripts/restore-rehearsal-report.ts \
 *     --archive plain-copy.zip \
 *     --database-url "postgres://rehearsal:$PGPW@localhost:5432/rehearsal" \
 *     --s3-endpoint http://localhost:9000 --bucket jithendar \
 *     --started-at 2026-12-20T05:00:00Z \
 *     --out rehearsal-report
 *
 * Options:
 *   --allow-growth <table>=<reason>  a table a background job of the rehearsal site wrote to (repeatable); the reason
 *                                    is written into the report. audit_log, backup_run, job and the setup admin in
 *                                    `user` are allowed without it.
 *   --started-at <ISO time>          when the rehearsal began (namespace created), for the end-to-end recovery time.
 * Exit code: 0 when every table and file matches, 1 when the report found a problem, 2 when it could not run.
 * The S3 endpoint must be the rehearsal's MinIO: Cloudflare R2 and Amazon S3 endpoints (where production lives) are
 * refused, so a report can never be produced from the production bucket by mistake.
 */
import fs from "node:fs";
import path from "node:path";
import { GetObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import postgres from "postgres";
import {
  compareRehearsal,
  countRestoredRows,
  hashRestoredFiles,
  readPlainArchive,
  readRestoreRun,
  renderRehearsalMarkdown,
  uploadSums,
  type GrowthAllowance,
  type ReadOnlyStore,
} from "../src/lib/backup/rehearsal-report";

function args(argv: string[]) {
  const one = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const many = (name: string) => argv.flatMap((a, i) => (a === `--${name}` && argv[i + 1] ? [argv[i + 1]!] : []));
  return { one, many };
}

/** Production's object storage lives on Cloudflare R2 (and could be on S3): never a rehearsal bucket. */
export function refusedEndpoint(endpoint: string): string | null {
  let host: string;
  try {
    host = new URL(endpoint).hostname.toLowerCase();
  } catch {
    return `--s3-endpoint ${endpoint} is not a URL`;
  }
  if (host.endsWith(".r2.cloudflarestorage.com") || host.endsWith(".amazonaws.com") || host === "amazonaws.com")
    return `--s3-endpoint ${host} is a cloud storage endpoint, where production lives. Point it at the rehearsal's MinIO (kubectl port-forward pod/minio 9000:9000, then http://localhost:9000).`;
  return null;
}

function readOnlyStore(s3: S3Client, Bucket: string): ReadOnlyStore {
  const status = (e: unknown) => (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
  return {
    async list(prefix) {
      const out: { key: string; size: number; lastModified: string | null }[] = [];
      let token: string | undefined;
      do {
        const r = await s3.send(new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken: token }));
        for (const o of r.Contents ?? []) if (o.Key) out.push({ key: o.Key, size: Number(o.Size ?? 0), lastModified: o.LastModified?.toISOString() ?? null });
        token = r.IsTruncated ? r.NextContinuationToken : undefined;
      } while (token);
      return out;
    },
    async read(key) {
      try {
        const r = await s3.send(new GetObjectCommand({ Bucket, Key: key }));
        if (!r.Body) return null;
        return { body: r.Body.transformToWebStream() as ReadableStream<Uint8Array>, size: Number(r.ContentLength ?? 0), contentType: r.ContentType ?? null, cacheControl: r.CacheControl ?? null };
      } catch (e) {
        if (status(e) === 404) return null;
        throw e;
      }
    },
  };
}

async function main(): Promise<number> {
  const { one, many } = args(process.argv.slice(2));
  const archivePath = one("archive");
  const databaseUrl = one("database-url");
  const endpoint = one("s3-endpoint");
  const bucket = one("bucket") ?? "jithendar";
  const out = one("out") ?? "rehearsal-report";
  const startedAt = one("started-at") ?? null;
  const accessKeyId = process.env.REHEARSAL_S3_ACCESS_KEY_ID;
  const secretAccessKey = process.env.REHEARSAL_S3_SECRET_ACCESS_KEY;
  const usage = [
    !archivePath && "--archive <plain copy zip>",
    !databaseUrl && "--database-url <the rehearsal database>",
    !endpoint && "--s3-endpoint <the rehearsal MinIO>",
    (!accessKeyId || !secretAccessKey) && "REHEARSAL_S3_ACCESS_KEY_ID and REHEARSAL_S3_SECRET_ACCESS_KEY in the environment",
  ].filter(Boolean);
  if (usage.length) {
    console.error(`Missing: ${usage.join(", ")}. See the comment at the top of this script.`);
    return 2;
  }
  const refused = refusedEndpoint(endpoint!);
  if (refused) {
    console.error(refused);
    return 2;
  }
  if (startedAt && Number.isNaN(Date.parse(startedAt))) {
    console.error(`--started-at ${startedAt} is not an ISO time`);
    return 2;
  }
  const allowGrowth: GrowthAllowance[] = [];
  for (const g of many("allow-growth")) {
    const i = g.indexOf("=");
    if (i <= 0 || !g.slice(i + 1).trim()) {
      console.error(`--allow-growth ${g}: write it as <table>=<reason>`);
      return 2;
    }
    allowGrowth.push({ table: g.slice(0, i), reason: g.slice(i + 1).trim() });
  }

  console.log(`Reading the plain copy ${archivePath} and checking it against SHA256SUMS…`);
  const archive = await readPlainArchive(await fs.openAsBlob(archivePath!));
  const tables = (archive.manifest.database?.perTable ?? []).map((t) => t.name);

  console.log(`Counting rows of ${tables.length} tables in one read-only transaction…`);
  const sql = postgres(databaseUrl!, { max: 1, connect_timeout: 10, prepare: false, onnotice: () => undefined });
  let rows: Map<string, number | null>;
  let restore: Awaited<ReturnType<typeof readRestoreRun>>;
  try {
    [rows, restore] = await sql.begin("isolation level repeatable read read only", async (tx) => {
      await tx.unsafe("set local statement_timeout = '120s'");
      const query = async <T,>(text: string) => (await tx.unsafe(text)) as unknown as T[];
      return [await countRestoredRows(query, tables), await readRestoreRun(query, archive.manifest.name)] as const;
    });
  } finally {
    await sql.end({ timeout: 5 });
  }

  const keys = [...uploadSums(archive.sums).keys()];
  console.log(`Hashing ${keys.length} restored files from ${bucket} at ${endpoint}…`);
  const s3 = new S3Client({ endpoint, region: "us-east-1", forcePathStyle: true, credentials: { accessKeyId: accessKeyId!, secretAccessKey: secretAccessKey! }, maxAttempts: 3 });
  const { files, extraFiles } = await hashRestoredFiles(readOnlyStore(s3, bucket), keys);
  s3.destroy();

  const report = compareRehearsal({ archive, rows, files, extraFiles, restore, allowGrowth, rehearsalStartedAt: startedAt, now: new Date() });
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
  const md = renderRehearsalMarkdown(report);
  fs.writeFileSync(path.join(out, "report.md"), md + "\n");
  console.log(`\n${md}\nWritten: ${path.join(out, "report.json")}, ${path.join(out, "report.md")}`);
  return report.ok ? 0 : 1;
}

// Only when run as a script (the test imports refusedEndpoint).
if (process.argv[1] && /restore-rehearsal-report\.ts$/.test(process.argv[1]))
  main().then(
    (code) => process.exit(code),
    (error: unknown) => {
      // The message only: never a stack with a connection string in it.
      console.error(`The report could not run: ${error instanceof Error ? error.message.replace(/postgres(ql)?:\/\/[^@\s]*@/g, "postgres://***@") : String(error)}`);
      process.exit(2);
    },
  );
