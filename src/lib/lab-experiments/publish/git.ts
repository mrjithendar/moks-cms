import type { BundleFile } from "./bundle";

/**
 * The scoped Git integration for experiment code (KAN-216, D-421): one repository (LAB_PUBLISH_REPO, default
 * mrjithendar/moks-lab), one fine-grained token with Contents and Pull requests on that repository only
 * (LAB_PUBLISH_GITHUB_TOKEN, from a Kubernetes Secret), one review branch per experiment (`lab/<experimentId>`), one
 * directory per experiment (`experiments/<experimentId>/`). Branches move only fast-forward; nothing is ever forced,
 * merged or deleted from here. LAB_PUBLISH=off pauses the integration without touching what is already in Git.
 */

export const DEFAULT_REPO = "mrjithendar/moks-lab";
const API = "https://api.github.com";
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
export const DIGEST_TRAILER = "Lab-Bundle-Digest";

export class PublishError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
  }
}

export type Access = { ok: true; repo: string; defaultBranch: string } | { ok: false; repo: string; code: "not_configured" | "repo_missing" | "no_access" | "no_push" | "paused" | "unreachable"; detail: string };
export type PrRef = { number: number; url: string; headSha: string; state: "open" | "closed"; merged: boolean; mergeSha: string | null };
export type PushInput = { branch: string; base: string; dir: string; files: readonly BundleFile[]; message: string; digest: string };
export type PushResult = { headSha: string; createdBranch: boolean; reused: boolean };

export interface GitPublisher {
  readonly repo: string;
  checkAccess(): Promise<Access>;
  push(input: PushInput): Promise<PushResult>;
  findOpenPr(branch: string): Promise<PrRef | null>;
  openPr(input: { branch: string; base: string; title: string; body: string }): Promise<PrRef>;
  getPr(number: number): Promise<PrRef>;
}

type Fetch = typeof fetch;
export type GitConfig = { repo: string; token: string | null; paused: boolean };

export function gitConfig(env: Record<string, string | undefined> = process.env): GitConfig {
  return {
    repo: (env.LAB_PUBLISH_REPO ?? "").trim() || DEFAULT_REPO,
    token: (env.LAB_PUBLISH_GITHUB_TOKEN ?? "").trim() || null,
    paused: (env.LAB_PUBLISH ?? "").trim().toLowerCase() === "off",
  };
}

type TreeEntry = { path: string; mode: string; type: string; sha: string | null };

/** The real client: GitHub REST over fetch, with the token in a header and never in a message or log. */
export function githubPublisher(cfg: GitConfig, fetchImpl: Fetch = fetch): GitPublisher {
  if (!REPO_RE.test(cfg.repo)) throw new PublishError("LAB_PUBLISH_REPO must be owner/name.", 500, "bad_repo");
  const base = `${API}/repos/${cfg.repo}`;
  async function call(method: string, url: string, body?: unknown): Promise<{ status: number; data: Record<string, unknown> & Record<string, unknown>[] }> {
    if (!cfg.token) throw new PublishError("No token for the experiment code repository (LAB_PUBLISH_GITHUB_TOKEN).", 503, "not_configured");
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method,
        headers: { authorization: `Bearer ${cfg.token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new PublishError("GitHub could not be reached.", 502, "unreachable");
    }
    const text = await res.text();
    let data: unknown = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = {};
    }
    return { status: res.status, data: data as Record<string, unknown> & Record<string, unknown>[] };
  }
  const fail = (what: string, status: number): never => {
    if (status === 401 || status === 403) throw new PublishError(`GitHub refused ${what}: the token lacks access to ${cfg.repo}.`, 403, "no_access");
    if (status === 404) throw new PublishError(`GitHub found nothing for ${what} in ${cfg.repo}.`, 404, "not_found");
    throw new PublishError(`GitHub answered ${status} for ${what}.`, 502, "github_error");
  };
  const pr = (d: Record<string, unknown>): PrRef => ({
    number: Number(d.number),
    url: String(d.html_url ?? ""),
    headSha: String((d.head as { sha?: string } | undefined)?.sha ?? ""),
    state: d.state === "closed" ? "closed" : "open",
    merged: Boolean(d.merged ?? d.merged_at),
    mergeSha: d.merged || d.merged_at ? String(d.merge_commit_sha ?? "") || null : null,
  });

  return {
    repo: cfg.repo,
    async checkAccess() {
      if (cfg.paused) return { ok: false, repo: cfg.repo, code: "paused", detail: "Publication is paused (LAB_PUBLISH=off)." };
      if (!cfg.token) return { ok: false, repo: cfg.repo, code: "not_configured", detail: "LAB_PUBLISH_GITHUB_TOKEN is not set." };
      let r;
      try {
        r = await call("GET", base);
      } catch (e) {
        return { ok: false, repo: cfg.repo, code: "unreachable", detail: e instanceof Error ? e.message : "GitHub could not be reached." };
      }
      if (r.status === 404) return { ok: false, repo: cfg.repo, code: "repo_missing", detail: `${cfg.repo} does not exist or the token cannot see it.` };
      if (r.status === 401 || r.status === 403) return { ok: false, repo: cfg.repo, code: "no_access", detail: `The token is refused for ${cfg.repo}.` };
      if (r.status !== 200) return { ok: false, repo: cfg.repo, code: "unreachable", detail: `GitHub answered ${r.status}.` };
      const perms = (r.data.permissions ?? {}) as { push?: boolean };
      if (!perms.push) return { ok: false, repo: cfg.repo, code: "no_push", detail: `The token can read ${cfg.repo} but cannot push to it.` };
      return { ok: true, repo: cfg.repo, defaultBranch: String(r.data.default_branch ?? "main") };
    },

    async push(input) {
      const ref = await call("GET", `${base}/git/ref/heads/${input.branch}`);
      let parent: string;
      let created = false;
      if (ref.status === 200) parent = String((ref.data.object as { sha: string }).sha);
      else if (ref.status === 404) {
        const b = await call("GET", `${base}/git/ref/heads/${input.base}`);
        if (b.status !== 200) fail(`the base branch ${input.base}`, b.status);
        parent = String((b.data.object as { sha: string }).sha);
        created = true;
      } else return fail(`the branch ${input.branch}`, ref.status);
      const head = await call("GET", `${base}/git/commits/${parent}`);
      if (head.status !== 200) fail("the branch head", head.status);
      if (!created && String(head.data.message ?? "").includes(`${DIGEST_TRAILER}: ${input.digest}`)) return { headSha: parent, createdBranch: false, reused: true };
      const baseTree = String((head.data.tree as { sha: string }).sha);
      const existing = await call("GET", `${base}/git/trees/${baseTree}?recursive=1`);
      if (existing.status !== 200) fail("the branch tree", existing.status);
      const prefix = `${input.dir}/`;
      const keep = new Set(input.files.map((f) => prefix + f.path));
      const stale: TreeEntry[] = ((existing.data.tree as unknown as TreeEntry[]) ?? [])
        .filter((e) => e.type === "blob" && e.path.startsWith(prefix) && !keep.has(e.path))
        .map((e) => ({ path: e.path, mode: e.mode, type: "blob", sha: null }));
      const entries: TreeEntry[] = [];
      for (const f of input.files) {
        const blob = await call("POST", `${base}/git/blobs`, { content: Buffer.from(f.content, "utf8").toString("base64"), encoding: "base64" });
        if (blob.status !== 201) fail(`a blob for ${f.path}`, blob.status);
        entries.push({ path: prefix + f.path, mode: f.mode === "0755" ? "100755" : "100644", type: "blob", sha: String(blob.data.sha) });
      }
      const tree = await call("POST", `${base}/git/trees`, { base_tree: baseTree, tree: [...entries, ...stale] });
      if (tree.status !== 201) fail("the tree", tree.status);
      const commit = await call("POST", `${base}/git/commits`, { message: `${input.message}\n\n${DIGEST_TRAILER}: ${input.digest}\n`, tree: tree.data.sha, parents: [parent] });
      if (commit.status !== 201) fail("the commit", commit.status);
      const sha = String(commit.data.sha);
      const moved = created
        ? await call("POST", `${base}/git/refs`, { ref: `refs/heads/${input.branch}`, sha })
        : await call("PATCH", `${base}/git/refs/heads/${input.branch}`, { sha, force: false });
      if (moved.status === 422 || moved.status === 409) throw new PublishError(`GitHub rejected the push to ${input.branch} (not a fast-forward or the branch moved).`, 409, "push_rejected");
      if (moved.status !== 200 && moved.status !== 201) fail(`the branch ${input.branch}`, moved.status);
      return { headSha: sha, createdBranch: created, reused: false };
    },

    async findOpenPr(branch) {
      const owner = cfg.repo.split("/")[0];
      const r = await call("GET", `${base}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}&per_page=10`);
      if (r.status !== 200) return fail("open pull requests", r.status);
      const list = Array.isArray(r.data) ? (r.data as Record<string, unknown>[]) : [];
      const first = list[0];
      return first ? pr(first) : null;
    },

    async openPr(input) {
      const r = await call("POST", `${base}/pulls`, { title: input.title, head: input.branch, base: input.base, body: input.body, draft: false, maintainer_can_modify: false });
      if (r.status === 422) {
        const again = await this.findOpenPr(input.branch);
        if (again) return again;
      }
      if (r.status !== 201) return fail("a new pull request", r.status);
      return pr(r.data);
    },

    async getPr(number) {
      const r = await call("GET", `${base}/pulls/${number}`);
      if (r.status !== 200) return fail(`pull request #${number}`, r.status);
      return pr(r.data);
    },
  };
}
