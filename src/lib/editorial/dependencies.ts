import { OUTDATED_PATTERNS } from "../seo-intel/article-rules";
import { blocksOf } from "../seo-intel/changeset";

/**
 * Content dependency inventory (Phase 13, D-353): what a published article depends on, read from its own text with
 * deterministic rules, never a model. Pure functions; lib/editorial/maintenance.ts stores and acts on them.
 *
 * - `package`: a pinned package (`pip install x==1.2.3`, `npm install x@1.2.3`, a Terraform provider's `source` and
 *   `version`, a Helm chart's `--version`), with its ecosystem; the registries in release-versions.ts know the latest.
 * - `image`: a container image and tag (`image:`, `FROM`, `docker run|pull`).
 * - `k8s_api`: a Kubernetes manifest's `apiVersion` and `kind`.
 * - `tool`: the program a shell command runs (`kubectl`, `helm`): the technologies the article's commands use.
 * - `doc`: an external documentation link; `github_repo`: a GitHub repository the article links to.
 *
 * `verified` marks a dependency that sits in a command the lab ran before (its versions are the "tested" ones readers
 * see). `block` is the article's block id ("b12", the same ids as the review queue's change sets).
 */

export const DEPENDENCY_KINDS = ["package", "image", "k8s_api", "tool", "doc", "github_repo"] as const;
export type DependencyKind = (typeof DEPENDENCY_KINDS)[number];
export type Dependency = {
  key: string;
  kind: DependencyKind;
  ecosystem: string | null;
  name: string;
  version: string | null;
  /** The line it was read from, at most 200 characters. */
  ref: string;
  block: string | null;
  verified: boolean;
};

/** A bound on what one article contributes (a very long article keeps the first ones). */
export const MAX_DEPENDENCIES = 200;

const SHELL = new Set(["bash", "sh", "shell", "console", "zsh", "terminal", "powershell", "ps", ""]);
/** Words that start a shell line but name no technology. */
const NOT_TOOLS = new Set(["cd", "echo", "export", "cat", "ls", "mkdir", "rm", "cp", "mv", "sudo", "set", "source", "printf", "sleep", "grep", "sed", "awk", "head", "tail", "chmod", "chown", "touch", "env", "true", "false", "if", "then", "fi", "for", "do", "done", "while", "exit", "wait", "eval", "unset", "tee", "xargs", "sort", "uniq", "wc", "cut", "tr", "find", "test", "time", "watch", "nohup", "exec", "read", "case", "esac", "else", "elif", "function", "return", "local", "pwd", "which", "type", "alias", "trap", "kill", "ps", "jq", "yq", "curl", "wget", "git"]);

const clip = (s: string) => s.trim().replace(/\s+/g, " ").slice(0, 200);
const keyOf = (kind: DependencyKind, ecosystem: string | null, name: string, version: string | null) => [kind, ecosystem ?? "", name.toLowerCase(), version ?? ""].join(":");

type Fence = { id: string; lang: string; code: string };

/** The fenced code blocks of a Markdown body, with their block ids. */
export function fencesOf(body: string): Fence[] {
  return blocksOf(body)
    .filter((b) => b.kind === "code")
    .map((b) => {
      const m = /^(\s*)(```|~~~)([^\n]*)\n([\s\S]*?)\n?\s*\2\s*$/.exec(b.source);
      return { id: b.id, lang: (b.lang ?? m?.[3]?.trim().split(/\s+/)[0] ?? "").toLowerCase(), code: m ? m[4]! : b.source };
    });
}

/** Commands of a shell line: `a && b | c` → each part (comments and prompts dropped). */
function commandsOfLine(line: string): string[] {
  const l = line.replace(/^\s*(\$|#|>|PS[^>]*>)\s+/, "").replace(/\s+#.*$/, "").trim();
  if (!l || l.startsWith("#")) return [];
  return l.split(/\s*(?:&&|\|\||;|\|)\s*/).map((p) => p.trim()).filter(Boolean);
}

/**
 * The article's dependencies. `verifiedCommands`: the commands the lab ran before (reverify.ts), whose dependencies are
 * marked `verified`. Pure, deterministic, bounded by MAX_DEPENDENCIES.
 */
export function extractDependencies(body: string, verifiedCommands: string[] = []): Dependency[] {
  const out = new Map<string, Dependency>();
  const fences = fencesOf(body);
  // A block is lab-verified when it holds the first line of a command the lab ran before.
  const firsts = verifiedCommands.map((c) => c.split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("#")) ?? "").filter(Boolean);
  const verifiedBlocks = new Set(fences.filter((f) => firsts.some((l) => f.code.includes(l))).map((f) => f.id));
  const add = (d: Omit<Dependency, "key" | "verified">) => {
    if (out.size >= MAX_DEPENDENCIES || !d.name) return;
    const key = keyOf(d.kind, d.ecosystem, d.name, d.version);
    if (out.has(key)) return;
    out.set(key, { ...d, key, verified: d.block != null && verifiedBlocks.has(d.block) });
  };

  for (const f of fences) {
    const lines = f.code.split("\n");
    // Kubernetes manifests: apiVersion with the kind of the same document.
    if (/^\s*apiVersion:/m.test(f.code)) {
      for (const doc of f.code.split(/^---\s*$/m)) {
        const api = /^\s*apiVersion:\s*["']?([a-z0-9.\-/]+)["']?\s*$/m.exec(doc);
        const kind = /^\s*kind:\s*["']?([A-Za-z]+)["']?\s*$/m.exec(doc);
        if (api) add({ kind: "k8s_api", ecosystem: "kubernetes", name: kind ? `${kind[1]}` : "manifest", version: api[1]!, ref: clip(`apiVersion: ${api[1]}${kind ? ` kind: ${kind[1]}` : ""}`), block: f.id });
      }
    }
    // Container images in manifests, compose files and Dockerfiles.
    for (const m of f.code.matchAll(/^\s*(?:-\s*)?image:\s*["']?([a-z0-9][a-z0-9._\-/:@]+?)["']?\s*$/gim)) addImage(add, m[1]!, m[0], f.id);
    for (const m of f.code.matchAll(/^\s*FROM\s+(?:--platform=\S+\s+)?([a-z0-9][a-z0-9._\-/:@]+)/gim)) addImage(add, m[1]!, m[0], f.id);
    // Terraform providers: source and version of one required_providers entry.
    for (const m of f.code.matchAll(/source\s*=\s*"([a-z0-9-]+\/[a-z0-9-]+)"\s*\n\s*version\s*=\s*"([^"]+)"/gi)) {
      add({ kind: "package", ecosystem: "terraform-provider", name: m[1]!.toLowerCase(), version: m[2]!.trim(), ref: clip(`${m[1]} ${m[2]}`), block: f.id });
    }
    // requirements.txt-style pins.
    if (/^(text|txt|requirements|pip|ini|)$/.test(f.lang)) {
      for (const l of lines) {
        const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*==\s*([0-9][0-9A-Za-z.+_-]*)\s*$/.exec(l);
        if (m) add({ kind: "package", ecosystem: "pypi", name: m[1]!.toLowerCase(), version: m[2]!, ref: clip(l), block: f.id });
      }
    }
    if (!SHELL.has(f.lang) && !/^(bash|sh|shell|console)/.test(f.lang)) continue;
    for (const line of lines) {
      for (const cmd of commandsOfLine(line)) {
        const words = cmd.split(/\s+/);
        const tool = (words[0] === "sudo" ? words[1] : words[0]) ?? "";
        const t = tool.replace(/^.*\//, "").toLowerCase();
        if (/^[a-z][a-z0-9._-]{1,40}$/.test(t) && !NOT_TOOLS.has(t)) add({ kind: "tool", ecosystem: null, name: t, version: null, ref: clip(cmd), block: f.id });
        // pip install pkg==1.2.3 (also python -m pip, pip3, uv pip)
        if (/\bpip3?\s+install\b/.test(cmd)) {
          for (const m of cmd.matchAll(/(?:^|\s)["']?([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?==([0-9][0-9A-Za-z.+_-]*)["']?/g)) add({ kind: "package", ecosystem: "pypi", name: m[1]!.toLowerCase(), version: m[2]!, ref: clip(cmd), block: f.id });
        }
        // npm install pkg@1.2.3, npx pkg@1.2.3
        if (/\b(?:npm\s+(?:i|install|add)|npx|pnpm\s+add|yarn\s+add)\b/.test(cmd)) {
          for (const m of cmd.matchAll(/(?:^|\s)((?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*)@(\d[0-9A-Za-z.+_-]*)/g)) add({ kind: "package", ecosystem: "npm", name: m[1]!.toLowerCase(), version: m[2]!, ref: clip(cmd), block: f.id });
        }
        // helm install|upgrade release chart --version x
        const helm = /\bhelm\s+(?:install|upgrade)\b(?:\s+--install)?\s+(?:-[^\s]+\s+)*\S+\s+([a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*|oci:\/\/\S+)(?:\s+\S+)*?\s+--version[ =]([0-9][0-9A-Za-z.+_-]*)/.exec(cmd);
        if (helm) add({ kind: "package", ecosystem: "helm-chart", name: helm[1]!.toLowerCase(), version: helm[2]!, ref: clip(cmd), block: f.id });
        // docker run|pull image:tag
        const docker = /\b(?:docker|podman|nerdctl)\s+(?:run|pull)\b(?:\s+(?:--?[a-z][\w-]*(?:[ =](?!-)\S+)?))*\s+([a-z0-9][a-z0-9._\-/]*:[0-9A-Za-z._-]+)/.exec(cmd);
        if (docker) addImage(add, docker[1]!, cmd, f.id);
      }
    }
  }

  // Links outside code: documentation and GitHub repositories.
  const prose = body.replace(/(```|~~~)[\s\S]*?\1/g, "");
  for (const m of prose.matchAll(/https?:\/\/[^\s)<>"'\]]+/g)) {
    const url = m[0].replace(/[.,;:!?]+$/, "");
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      continue;
    }
    const gh = u.hostname === "github.com" ? /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/.exec(u.pathname) : null;
    if (gh && !["orgs", "topics", "sponsors", "features", "marketplace"].includes(gh[1]!)) {
      add({ kind: "github_repo", ecosystem: "github", name: `${gh[1]}/${gh[2]!.replace(/\.git$/, "")}`.toLowerCase(), version: null, ref: clip(url), block: null });
    }
    add({ kind: "doc", ecosystem: null, name: url.slice(0, 500), version: null, ref: clip(url), block: null });
  }
  return [...out.values()];
}

function addImage(add: (d: Omit<Dependency, "key" | "verified">) => void, raw: string, ref: string, block: string) {
  const at = raw.split("@")[0]!;
  const i = at.lastIndexOf(":");
  const slash = at.lastIndexOf("/");
  const [name, tag] = i > slash ? [at.slice(0, i), at.slice(i + 1)] : [at, null];
  if (!name || name.includes("$")) return;
  add({ kind: "image", ecosystem: "oci", name: name.toLowerCase(), version: tag, ref: clip(ref), block });
}

// --- Relevance ---------------------------------------------------------------------------------------------------

/** "1.2.3" → [1, 2, 3]; "~> 5.0" → [5, 0]; null when there is no number. */
export function versionParts(v: string | null | undefined): number[] | null {
  const m = /(\d+(?:\.\d+)*)/.exec(String(v ?? ""));
  return m ? m[1]!.split(".").map(Number) : null;
}

export type Relevance = { relevant: boolean; level: "major" | "minor" | "patch" | "same" | "unknown"; why: string };

/**
 * Is a newer release relevant to an article that pins `used`? A new major or minor release is (examples may change);
 * a patch release, or an article on the latest version, is not. Deterministic.
 */
export function assessRelease(used: string | null, latest: string | null): Relevance {
  const a = versionParts(used);
  const b = versionParts(latest);
  if (!a || !b) return { relevant: false, level: "unknown", why: "no comparable version" };
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x === y) continue;
    if (y < x) return { relevant: false, level: "same", why: `the article uses ${used}, newer than ${latest}` };
    const level = i === 0 ? "major" : i === 1 ? "minor" : "patch";
    return { relevant: level !== "patch", level, why: `${level} release ${latest} since the article's ${used}` };
  }
  return { relevant: false, level: "same", why: `the article uses the latest release (${latest})` };
}

// --- Deprecated APIs and obsolete configuration ---------------------------------------------------------------------

const DEPRECATION_GUIDE = "https://kubernetes.io/docs/reference/using-api/deprecation-guide/";

/**
 * Kubernetes APIs that were removed, and the replacement where a plain apiVersion swap keeps the manifest valid. Where
 * it does not (Ingress v1 changed its backend fields; apps/v1 needs a selector), no automatic correction is proposed.
 */
export const REMOVED_K8S_APIS: { apiVersion: string; kinds: string[] | null; removedIn: string; replacement: string | null; needs?: RegExp; source: string }[] = [
  { apiVersion: "extensions/v1beta1", kinds: ["Deployment", "DaemonSet", "ReplicaSet"], removedIn: "1.16", replacement: "apps/v1", needs: /^\s*selector:/m, source: `${DEPRECATION_GUIDE}#v1-16` },
  { apiVersion: "apps/v1beta1", kinds: ["Deployment", "StatefulSet", "ReplicaSet"], removedIn: "1.16", replacement: "apps/v1", needs: /^\s*selector:/m, source: `${DEPRECATION_GUIDE}#v1-16` },
  { apiVersion: "apps/v1beta2", kinds: null, removedIn: "1.16", replacement: "apps/v1", needs: /^\s*selector:/m, source: `${DEPRECATION_GUIDE}#v1-16` },
  { apiVersion: "extensions/v1beta1", kinds: ["Ingress"], removedIn: "1.22", replacement: null, source: `${DEPRECATION_GUIDE}#v1-22` },
  { apiVersion: "networking.k8s.io/v1beta1", kinds: ["Ingress"], removedIn: "1.22", replacement: null, source: `${DEPRECATION_GUIDE}#v1-22` },
  { apiVersion: "networking.k8s.io/v1beta1", kinds: ["IngressClass"], removedIn: "1.22", replacement: "networking.k8s.io/v1", source: `${DEPRECATION_GUIDE}#v1-22` },
  { apiVersion: "rbac.authorization.k8s.io/v1beta1", kinds: null, removedIn: "1.22", replacement: "rbac.authorization.k8s.io/v1", source: `${DEPRECATION_GUIDE}#v1-22` },
  { apiVersion: "batch/v1beta1", kinds: ["CronJob"], removedIn: "1.25", replacement: "batch/v1", source: `${DEPRECATION_GUIDE}#v1-25` },
  { apiVersion: "policy/v1beta1", kinds: ["PodDisruptionBudget"], removedIn: "1.25", replacement: "policy/v1", source: `${DEPRECATION_GUIDE}#v1-25` },
  { apiVersion: "policy/v1beta1", kinds: ["PodSecurityPolicy"], removedIn: "1.25", replacement: null, source: `${DEPRECATION_GUIDE}#v1-25` },
  { apiVersion: "autoscaling/v2beta1", kinds: ["HorizontalPodAutoscaler"], removedIn: "1.25", replacement: "autoscaling/v2", source: `${DEPRECATION_GUIDE}#v1-25` },
  { apiVersion: "autoscaling/v2beta2", kinds: ["HorizontalPodAutoscaler"], removedIn: "1.26", replacement: "autoscaling/v2", source: `${DEPRECATION_GUIDE}#v1-26` },
  { apiVersion: "flowcontrol.apiserver.k8s.io/v1beta2", kinds: null, removedIn: "1.29", replacement: "flowcontrol.apiserver.k8s.io/v1", source: `${DEPRECATION_GUIDE}#v1-29` },
];

export function removedApi(apiVersion: string, kind: string) {
  return REMOVED_K8S_APIS.find((r) => r.apiVersion === apiVersion && (!r.kinds || r.kinds.includes(kind))) ?? null;
}

/** Obsolete configuration with a safe textual replacement (the regression run checks it). */
export const OBSOLETE_REPLACEMENTS: { re: RegExp; from: string; to: string; label: string }[] = [
  { re: /\bdocker-compose\s+(up|down|build|run|pull|logs|ps|exec)\b/, from: "docker-compose ", to: "docker compose ", label: "docker-compose v1 command (Compose v2 is `docker compose`)" },
];

export { OUTDATED_PATTERNS };
