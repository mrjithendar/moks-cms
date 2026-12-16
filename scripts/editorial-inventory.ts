/**
 * Editorial inventory (KAN-170, D-398): which calendar items, posts, drafts, flow runs, topics and site-repository
 * article files disagree with each other, by category with ids, and a dry-run plan for each category. It changes
 * nothing anywhere:
 * - the database is read in one REPEATABLE READ, READ ONLY transaction (PostgreSQL refuses any write in it), page by
 *   page (keyset, --page-size rows a query), with a statement timeout;
 * - the site repository is only listed (content/<collection>/<slug>.mdx file names), never read or written;
 * - the plan is printed, never applied: a bulk change needs the owner's explicit approval and is a separate change.
 *
 * Run it against a copy first (a restore rehearsal database), then in production with a read-only role if you have one:
 *
 *   kubectl -n jithendar port-forward svc/postgres 5432:5432 &
 *   npx tsx scripts/editorial-inventory.ts \
 *     --database-url "postgres://readonly:$PGPW@localhost:5432/jithendar" \
 *     --site-dir ../jithendar.com \
 *     --out editorial-inventory
 *
 * Options:
 *   --database-url <url>        or DATABASE_URL
 *   --site-dir <dir>            the site repository (its content/ folder); without it the Git file checks are skipped
 *   --out <dir>                 where report.json and report.md go (default editorial-inventory)
 *   --page-size <n>             rows per query (default 500); --max-rows <n> per table (default 20000)
 *   --stale-run-minutes <n>     an active flow run untouched this long is stale (default 60)
 *   --stuck-draft-minutes <n>   a generating draft with no run, untouched this long, is stuck (default 60)
 *   --failed-idle-days <n>      an item in a failed state this long is idle (default 7)
 * Exit code: 0 report written (findings or not), 2 could not run.
 */
import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { buildReport, gitFilesOf, readSnapshot, renderInventoryMarkdown, type ReadQuery } from "../src/lib/editorial/inventory";

function args(argv: string[]) {
  const one = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const num = (name: string) => {
    const v = one(name);
    if (v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`--${name} must be a positive number`);
    return n;
  };
  return { one, num };
}

/** Relative paths of every .mdx file under <siteDir>/content (names only; no file is opened). */
export function listContentFiles(siteDir: string): string[] {
  const root = path.join(siteDir, "content");
  if (!fs.existsSync(root)) throw new Error(`${root} does not exist: --site-dir must be the site repository`);
  return (fs.readdirSync(root, { recursive: true, withFileTypes: true }) as fs.Dirent[])
    .filter((d) => d.isFile() && d.name.endsWith(".mdx"))
    .map((d) => path.relative(siteDir, path.join(d.parentPath, d.name)));
}

async function main(): Promise<number> {
  const { one, num } = args(process.argv.slice(2));
  const databaseUrl = one("database-url") ?? process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("Give --database-url or DATABASE_URL.");
    return 2;
  }
  const out = one("out") ?? "editorial-inventory";
  const siteDir = one("site-dir");
  const gitFiles = siteDir ? gitFilesOf(listContentFiles(siteDir)) : null;
  const opts = { pageSize: num("page-size"), maxRows: num("max-rows"), staleRunMinutes: num("stale-run-minutes"), stuckDraftMinutes: num("stuck-draft-minutes"), failedIdleDays: num("failed-idle-days") };

  console.log("Reading the editorial records in one read-only transaction…");
  const sql = postgres(databaseUrl, { max: 1, connect_timeout: 10, prepare: false, onnotice: () => undefined });
  let snapshot: Awaited<ReturnType<typeof readSnapshot>>;
  try {
    snapshot = await sql.begin("isolation level repeatable read read only", async (tx) => {
      await tx.unsafe("set local statement_timeout = '120s'");
      const query: ReadQuery = async <T,>(text: string) => (await tx.unsafe(text)) as unknown as T[];
      return readSnapshot(query, { ...opts, gitFiles });
    });
  } finally {
    await sql.end({ timeout: 5 });
  }

  const report = buildReport(snapshot, opts);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
  const md = renderInventoryMarkdown(report);
  fs.writeFileSync(path.join(out, "report.md"), md + "\n");
  console.log(`\n${md}\n\nWritten: ${path.join(out, "report.json")}, ${path.join(out, "report.md")}. Dry run: nothing was changed.`);
  return 0;
}

// Only when run as a script (the test imports listContentFiles).
if (process.argv[1] && /editorial-inventory\.ts$/.test(process.argv[1]))
  main().then(
    (code) => process.exit(code),
    (error: unknown) => {
      // The message only: never a stack with a connection string in it.
      console.error(`The inventory could not run: ${error instanceof Error ? error.message.replace(/postgres(ql)?:\/\/[^@\s]*@/g, "postgres://***@") : String(error)}`);
      process.exit(2);
    },
  );
