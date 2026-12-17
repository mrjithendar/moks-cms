import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { ACTIVE_POLICY, type PolicyBundle } from "@/lib/lab-cloud/infra-policy";
import type { SourceFile } from "./generate";

/**
 * Checks of generated experiment source (KAN-212, D-417), before anything asks for cloud access. Static checks always
 * run: forbidden files (state, plans, packages, credentials), secrets, Terraform syntax, providers (only those the
 * infrastructure policy allows, each pinned exactly), remote modules, provisioners, backends, resource types and
 * name lengths. Tool checks run where the tool is present (gofmt, python3 -m py_compile, terraform fmt) and are
 * otherwise listed as not run, never as passed. `terraform validate` needs `terraform init` with the provider, which
 * only the Lab can download: it is always listed as not run here and runs in the Lab Job (Phase 34).
 */

export type Finding = { code: string; path: string; message: string };
export type Validation = { ok: boolean; findings: Finding[]; ran: string[]; unrun: { check: string; why: string }[] };

const FORBIDDEN: [RegExp, string][] = [
  [/(^|\/)\.terraform(\/|$)/, "a Terraform provider cache"],
  [/\.tfstate(\.|$)/, "Terraform state"],
  [/(\.tfplan$|(^|\/)(plan|tfplan)\.(bin|out|json)$)/, "a raw Terraform plan"],
  [/\.tfvars(\.json)?$/, "a variables file (values are given at plan time)"],
  [/\.(zip|jar|so|exe)$|(^|\/)(bootstrap|dist\/.*)$/, "a built binary or package"],
  [/(^|\/)\.env(\.|$)|\.(pem|key|p12|pfx)$|(^|\/)credentials$/, "credentials"],
];

const SECRETS: [RegExp, string][] = [
  [/\b(AKIA|ASIA|AGPA|AIDA|AROA)[0-9A-Z]{16}\b/, "an AWS access key id"],
  [/aws_secret_access_key|aws_session_token|\bsecret_key\s*=|\baccess_key\s*=|\btoken\s*=\s*"/i, "a credential setting"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "a private key"],
  [/\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/, "a GitHub token"],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/, "a Slack token"],
  [/(?<![A-Za-z0-9/+])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/, "a 40-character secret-like string"],
];

const TOP_LEVEL = new Set(["terraform", "provider", "resource", "data", "module", "variable", "output", "locals", "moved", "import", "removed", "check"]);

/** Terraform text with comments and string contents blanked, or the syntax error. Handles heredocs and ${...}. */
export function scanHcl(src: string): { code: string } | { error: string } {
  let out = "";
  const stack: string[] = [];
  const close: Record<string, string> = { "{": "}", "[": "]", "(": ")" };
  let i = 0;
  let line = 1;
  while (i < src.length) {
    const c = src[i]!;
    if (c === "\n") line++;
    if (c === "#" || (c === "/" && src[i + 1] === "/")) {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end < 0) return { error: `line ${line}: unterminated comment` };
      line += src.slice(i, end).split("\n").length - 1;
      i = end + 2;
      continue;
    }
    if (c === "<" && src[i + 1] === "<") {
      const m = /^<<-?([A-Za-z_][A-Za-z0-9_]*)\n/.exec(src.slice(i));
      if (m) {
        const end = new RegExp(`\\n\\s*${m[1]}\\s*(\\n|$)`).exec(src.slice(i + m[0].length - 1));
        if (!end) return { error: `line ${line}: unterminated heredoc ${m[1]}` };
        const skip = m[0].length - 1 + end.index + end[0].length;
        line += src.slice(i, i + skip).split("\n").length - 1;
        out += '""\n';
        i += skip;
        continue;
      }
    }
    if (c === '"') {
      let j = i + 1;
      let depth = 0;
      while (j < src.length) {
        const d = src[j]!;
        if (d === "\n" && depth === 0) return { error: `line ${line}: unterminated string` };
        if (d === "\\") {
          j += 2;
          continue;
        }
        if (d === "$" && src[j + 1] === "{") {
          depth++;
          j += 2;
          continue;
        }
        if (d === "}" && depth > 0) depth--;
        else if (d === '"' && depth === 0) break;
        j++;
      }
      if (j >= src.length) return { error: `line ${line}: unterminated string` };
      out += '""';
      i = j + 1;
      continue;
    }
    if (c in close) stack.push(c);
    else if (c === "}" || c === "]" || c === ")") {
      const open = stack.pop();
      if (!open || close[open] !== c) return { error: `line ${line}: unexpected ${c}` };
    }
    out += c;
    i++;
  }
  if (stack.length) return { error: `unclosed ${stack.at(-1)}` };
  return { code: out };
}

/** Blocks at the top level: their keyword and labels, from source whose strings are kept (labels are strings). */
function topBlocks(src: string): { keyword: string; labels: string[] }[] {
  const scanned = scanHcl(src);
  if ("error" in scanned) return [];
  const blocks: { keyword: string; labels: string[] }[] = [];
  const noComments = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"])(#|\/\/).*$/gm, "$1");
  let depth = 0;
  for (const raw of noComments.split("\n")) {
    const lineText = raw.trim();
    if (depth === 0) {
      const m = /^([A-Za-z_][A-Za-z0-9_-]*)((?:\s+"[^"]*")*)\s*\{/.exec(lineText);
      if (m) blocks.push({ keyword: m[1]!, labels: [...m[2]!.matchAll(/"([^"]*)"/g)].map((x) => x[1]!) });
    }
    const code = scanHcl(raw);
    const plain = "code" in code ? code.code : lineText;
    for (const ch of plain) {
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
    }
  }
  return blocks;
}

const providerAddress = (source: string) => (source.split("/").length === 2 ? `registry.terraform.io/${source}` : source).toLowerCase();

function checkTerraform(f: SourceFile, policy: PolicyBundle, findings: Finding[]) {
  const add = (code: string, message: string) => findings.push({ code, path: f.path, message });
  const scanned = scanHcl(f.content);
  if ("error" in scanned) return add("terraform_syntax", `Terraform syntax: ${scanned.error}.`);
  const blocks = topBlocks(f.content);
  for (const b of blocks) if (!TOP_LEVEL.has(b.keyword)) add("terraform_syntax", `Unknown top-level block "${b.keyword}".`);
  const allowedProviders = new Set(policy.providers.map((p) => p.toLowerCase()));
  const local = new Set(policy.providers.map((p) => p.split("/").at(-1)!));
  for (const m of f.content.matchAll(/required_providers\s*\{([\s\S]*?)\n\s{2}\}/g)) {
    for (const p of m[1]!.matchAll(/(\w+)\s*=\s*\{([^}]*)\}/g)) {
      const source = /source\s*=\s*"([^"]+)"/.exec(p[2]!)?.[1];
      const version = /version\s*=\s*"([^"]+)"/.exec(p[2]!)?.[1];
      if (!source || !allowedProviders.has(providerAddress(source))) add("unexpected_provider", `Provider ${p[1]} (${source ?? "no source"}) is not allowed by ${policy.version}.`);
      if (!version || !/^=?\s*\d+\.\d+\.\d+$/.test(version.trim())) add("unpinned_provider", `Provider ${p[1]} must be pinned to one exact version, not "${version ?? ""}".`);
    }
  }
  const rv = /required_version\s*=\s*"([^"]+)"/.exec(f.content)?.[1];
  if (rv !== undefined && !/^=?\s*\d+\.\d+\.\d+$/.test(rv.trim())) add("unpinned_terraform", `required_version must be one exact version, not "${rv}".`);
  for (const b of blocks) {
    if (b.keyword === "provider" && !local.has(b.labels[0] ?? "")) add("unexpected_provider", `Provider block "${b.labels[0]}" is not allowed by ${policy.version}.`);
    if ((b.keyword === "resource" || b.keyword === "data") && !local.has((b.labels[0] ?? "").split("_")[0]!)) add("unexpected_provider", `${b.keyword} "${b.labels[0]}" belongs to a provider ${policy.version} does not allow.`);
    if (b.keyword === "resource" && !policy.resources[b.labels[0] ?? ""]) add("resource_not_allowed", `Resource type ${b.labels[0]} is not in ${policy.version}.`);
  }
  if (/\bprovisioner\s+"/.test(scanned.code.replace(/""/g, "")) || /\bprovisioner\s+"[^"]*"/.test(f.content)) add("provisioner", "Provisioners (local-exec, remote-exec, file) are not allowed.");
  if (/\bbackend\s+"[^"]*"\s*\{/.test(f.content) || /\bcloud\s*\{/.test(scanned.code)) add("backend_in_source", "No backend in generated source: the Lab gives the remote state backend at init (Phase 34).");
  for (const m of f.content.matchAll(/\bsource\s*=\s*"([^"]+)"/g)) {
    const s = m[1]!;
    const isProvider = /^[\w.-]+\/[\w.-]+(\/[\w.-]+)?$/.test(s) && !s.startsWith(".");
    if (!isProvider && !s.startsWith("./") && !s.startsWith("../")) add("remote_module", `Module source ${s} is not a local path: modules are versioned in this tree.`);
  }
  if (/\b\d{12}\b/.test(scanned.code)) add("account_literal", "A 12-digit account number is written in the source: accounts are given at plan time.");
}

function run(cmd: string, args: string[], cwd: string): Promise<{ ok: boolean; out: string; missing: boolean }> {
  return promisify(execFile)(cmd, args, { cwd, timeout: 60_000 })
    .then(({ stdout, stderr }) => ({ ok: true, out: `${stdout}${stderr}`, missing: false }))
    .catch((err: NodeJS.ErrnoException & { stdout?: string; stderr?: string }) => ({ ok: false, out: `${err.stdout ?? ""}${err.stderr ?? ""}`.trim() || err.message, missing: err.code === "ENOENT" }));
}

/** Writes a source tree to `dir` (created if needed). Used by the tool checks, the tests and the Lab bundle. */
export async function writeTree(dir: string, files: SourceFile[]): Promise<void> {
  for (const f of files) {
    const p = path.join(dir, f.path);
    if (!p.startsWith(path.resolve(dir) + path.sep)) throw new Error(`Path ${f.path} leaves the tree.`);
    await mkdir(path.dirname(p), { recursive: true });
    await writeFile(p, f.content, { mode: f.mode === "0755" ? 0o755 : 0o644 });
  }
}

export type ValidateOptions = { policy?: PolicyBundle; tools?: boolean; maxNameLength?: number };

export async function validateSource(files: SourceFile[], opts: ValidateOptions = {}): Promise<Validation> {
  const policy = opts.policy ?? ACTIVE_POLICY;
  const findings: Finding[] = [];
  const ran = ["forbidden-files", "secret-scan", "terraform-static", "provider-pins", "name-lengths"];
  const unrun: Validation["unrun"] = [{ check: "terraform validate", why: "needs terraform init with the pinned provider, which only the Lab can download; runs in the Lab Job (Phase 34)" }];
  for (const f of files) {
    for (const [re, what] of FORBIDDEN) if (re.test(f.path)) findings.push({ code: "forbidden_file", path: f.path, message: `${what} must never be in the source.` });
    for (const [re, what] of SECRETS) if (re.test(f.content)) findings.push({ code: "secret", path: f.path, message: `Looks like ${what}.` });
    if (f.content.includes("\r")) findings.push({ code: "format", path: f.path, message: "CRLF line endings." });
    if (!f.content.endsWith("\n")) findings.push({ code: "format", path: f.path, message: "No final newline." });
    if (f.path.endsWith(".tf")) checkTerraform(f, policy, findings);
  }
  const maxName = opts.maxNameLength ?? 64;
  for (const f of files.filter((x) => x.path.endsWith("main.tf") && x.path.includes("/cells/"))) {
    const exp = /experiment_id\s*=\s*"([^"]+)"/.exec(f.content)?.[1] ?? "";
    const mem = /memory_mb\s*=\s*(\d+)/.exec(f.content)?.[1] ?? "";
    const longest = `moks-lab-${exp}-${mem}-py`;
    if (longest.length > maxName) findings.push({ code: "name_too_long", path: f.path, message: `Function name ${longest} is longer than ${maxName} characters: use a shorter experiment id.` });
  }

  if (opts.tools !== false) {
    const dir = await mkdtemp(path.join(tmpdir(), "lab-gen-"));
    try {
      await writeTree(dir, files);
      const gofmt = await run("gofmt", ["-l", "handlers/go"], dir);
      if (gofmt.missing) unrun.push({ check: "gofmt", why: "gofmt is not installed here" });
      else {
        ran.push("gofmt");
        if (!gofmt.ok || gofmt.out.trim()) findings.push({ code: "format", path: "handlers/go", message: `gofmt: ${gofmt.out.trim() || "failed"}` });
      }
      const py = await run("python3", ["-m", "py_compile", "handlers/python/handler.py", "harness/run.py"], dir);
      if (py.missing) unrun.push({ check: "python compile", why: "python3 is not installed here" });
      else {
        ran.push("python compile");
        if (!py.ok) findings.push({ code: "python_syntax", path: "handlers/python", message: py.out });
      }
      const tf = await run("terraform", ["fmt", "-check", "-recursive", "-diff", "."], dir);
      if (tf.missing) unrun.push({ check: "terraform fmt", why: "terraform is not installed here; it runs in the Lab image" });
      else {
        ran.push("terraform fmt");
        if (!tf.ok) findings.push({ code: "format", path: "terraform", message: `terraform fmt: ${tf.out}` });
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  } else unrun.push({ check: "gofmt, python compile, terraform fmt", why: "tool checks were turned off for this call" });

  return { ok: findings.length === 0, findings, ran, unrun };
}
