/**
 * Originality baseline (KAN-171, D-389): the originality score of every published article, so the owner can see what
 * the minimum would flag before relying on it. It changes nothing anywhere:
 * - the database is read in one REPEATABLE READ, READ ONLY transaction (PostgreSQL refuses any write in it), page by
 *   page (keyset on id, --page-size rows a query, at most --max-posts), with a statement timeout;
 * - no model is called and nothing is sent anywhere: the score is computed in this process;
 * - the report is written to local files only.
 *
 * Run it against a copy first (a restore rehearsal database), then in production with a read-only role if you have one:
 *
 *   kubectl -n jithendar port-forward svc/postgres 5432:5432 &
 *   npx tsx scripts/originality-baseline.ts \
 *     --database-url "postgres://readonly:$PGPW@localhost:5432/jithendar" \
 *     --out originality-baseline
 *
 * Options:
 *   --database-url <url>   or DATABASE_URL
 *   --out <dir>            where report.json and report.md go (default originality-baseline)
 *   --min-score <n>        the minimum to count against (default: the code default, 60)
 *   --page-size <n>        rows per query (default 200); --max-posts <n> (default 5000)
 * Exit code: 0 report written, 2 could not run.
 */
import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { DEFAULT_ORIGINALITY } from "../src/lib/editorial/quality/originality";
import { originalityBaseline, renderBaselineMarkdown, type BaselinePost } from "../src/lib/editorial/quality/originality-baseline";

export function parseArgs(argv: string[]): { databaseUrl: string | undefined; out: string; minScore: number; pageSize: number; maxPosts: number } {
  const one = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const num = (name: string, fallback: number, max: number) => {
    const v = one(name);
    if (v === undefined) return fallback;
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0 || n > max) throw new Error(`--${name} must be a whole number from 1 to ${max}`);
    return n;
  };
  return {
    databaseUrl: one("database-url") ?? process.env.DATABASE_URL,
    out: one("out") ?? "originality-baseline",
    minScore: num("min-score", DEFAULT_ORIGINALITY.minScore ?? 60, 100),
    pageSize: num("page-size", 200, 2000),
    maxPosts: num("max-posts", 5000, 50_000),
  };
}

async function main(): Promise<number> {
  const a = parseArgs(process.argv.slice(2));
  if (!a.databaseUrl) {
    console.error("Give --database-url or DATABASE_URL.");
    return 2;
  }
  console.log("Reading the published articles in one read-only transaction…");
  const sql = postgres(a.databaseUrl, { max: 1, connect_timeout: 10, prepare: false, onnotice: () => undefined });
  let posts: BaselinePost[] = [];
  try {
    posts = await sql.begin("isolation level repeatable read read only", async (tx) => {
      await tx.unsafe("set local statement_timeout = '120s'");
      const out: BaselinePost[] = [];
      let after = "";
      while (out.length < a.maxPosts) {
        const rows = (await tx`
          select id::text as id, collection, slug, title, coalesce(body, '') as body from post
          where deleted_at is null and status = 'published' and id::text > ${after}
          order by id::text limit ${Math.min(a.pageSize, a.maxPosts - out.length)}`) as unknown as { id: string; collection: string; slug: string; title: string; body: string }[];
        if (!rows.length) break;
        for (const r of rows) out.push({ id: r.id, path: `/${r.collection}/${r.slug}`, title: r.title, body: r.body });
        after = rows[rows.length - 1]!.id;
      }
      return out;
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
  const report = originalityBaseline(posts, { ...DEFAULT_ORIGINALITY, minScore: a.minScore });
  fs.mkdirSync(a.out, { recursive: true });
  fs.writeFileSync(path.join(a.out, "report.json"), JSON.stringify(report, null, 2) + "\n");
  const md = renderBaselineMarkdown(report);
  fs.writeFileSync(path.join(a.out, "report.md"), md + "\n");
  console.log(`\n${md}\n\nWritten: ${path.join(a.out, "report.json")}, ${path.join(a.out, "report.md")}. Read only: nothing was changed.`);
  return 0;
}

// Only when run as a script (the test imports parseArgs).
if (process.argv[1] && /originality-baseline\.ts$/.test(process.argv[1]))
  main().then(
    (code) => process.exit(code),
    (error: unknown) => {
      // The message only: never a stack with a connection string in it.
      console.error(`The baseline could not run: ${error instanceof Error ? error.message.replace(/postgres(ql)?:\/\/[^@\s]*@/g, "postgres://***@") : String(error)}`);
      process.exit(2);
    },
  );
