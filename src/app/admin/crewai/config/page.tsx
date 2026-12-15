import Link from "next/link";
import { redirect } from "next/navigation";
import { AdminHeader, Card, Table, td, th } from "@/components/admin/ui";
import { PageViewPicker } from "@/components/admin/PageViewPicker";
import { Ago } from "@/components/crewai/Ago";
import { BundleTransfer } from "@/components/crewai/config/BundleTransfer";
import { ConfigStatus, syncLabel } from "@/components/crewai/config/ConfigStatus";
import { RepoBrowser } from "@/components/crewai/config/RepoBrowser";
import { RepoSync } from "@/components/crewai/config/RepoSync";
import { RollbackButton } from "@/components/crewai/config/RollbackButton";
import { repoSummary } from "@/lib/crewai/bundle/repo";
import { hasSyncTable, listSyncs, syncStatus, type SyncRecord, type SyncStatus } from "@/lib/crewai/bundle/sync";
import { settingsHref } from "@/lib/settings-areas";

export const metadata = { title: "Configuration" };
export const dynamic = "force-dynamic";

/**
 * AI & automation → Configuration (D-101): the CrewAI configuration as files in the site's repository (crewconfig/). Overview:
 * what runs, its version, Git revision, drift, and the two directions between the site and Git. Repository: browse,
 * edit, validate, history, compare, revert. Import / export: a bundle as a file. History: every import and export, with
 * rollback. The repository and its token are set in Editorial → Settings → Configuration repository (a tab here until
 * 2026-11-26; ?tab=settings is sent there).
 */
export default async function CrewaiConfigPage({ searchParams }: { searchParams: Promise<{ tab?: string; group?: string }> }) {
  const sp = await searchParams;
  if (sp.tab === "settings") redirect(settingsHref("crewai-repository"));
  if (sp.tab && ["overview", "repository", "transfer", "history"].includes(sp.tab)) {
    const group = sp.group ? `?group=${encodeURIComponent(sp.group)}` : "";
    redirect(`/admin/crewai/config${group}#${sp.tab}`);
  }
  const ready = await hasSyncTable().catch(() => false);
  const summary = await repoSummary();
  const [status, syncs] = await Promise.all([syncStatus(), ready ? listSyncs(100) : []]);
  return (
    <>
      <AdminHeader
        title="Configuration"
        description="Every crew, agent, task, flow, skill, schedule and content source as reviewable files in the site's repository: edited here or in Git, imported after every deployment, with history, drift and rollback."
        actions={
          <>
            {summary.webUrl && <a className="text-sm text-fg-muted underline" href={summary.webUrl} target="_blank" rel="noreferrer">{summary.repo}/{summary.path}</a>}
            <Link href={settingsHref("crewai-repository")} className="text-sm text-fg-muted underline">Repository settings</Link>
          </>
        }
      />
      <PageViewPicker group="ai-settings" current="config" />
      {!ready && <Card className="mb-6"><p className="text-sm text-fg-muted">Import and export work once database migration 0042 is applied (the web app applies it when it starts).</p></Card>}
      <div className="space-y-6">
        <section id="overview" className="scroll-mt-24">
          <h2 className="mb-3 font-semibold text-fg">Overview</h2>
          <Overview status={status} configured={summary.configured} mode={summary.mode} webUrl={summary.webUrl} ready={ready} />
        </section>
        <section id="repository" className="scroll-mt-24">
          <h2 className="mb-3 font-semibold text-fg">Repository</h2>
          {summary.configured ? <RepoBrowser webUrl={summary.webUrl} /> : <Card><Link href={settingsHref("crewai-repository")} className="link">Set up the configuration repository</Link></Card>}
        </section>
        <section id="transfer" className="scroll-mt-24">
          <h2 className="mb-3 font-semibold text-fg">Import / export</h2>
          <BundleTransfer disabled={!ready} />
        </section>
        <section id="history" className="scroll-mt-24">
          <h2 className="mb-3 font-semibold text-fg">Sync history</h2>
          <History ready={ready} items={syncs} />
        </section>
      </div>
    </>
  );
}

function Overview({ status, configured, mode, webUrl, ready }: { status: SyncStatus; configured: boolean; mode: "commit" | "pull_request"; webUrl: string | null; ready: boolean }) {
  return (
    <div className="space-y-6">
      <Card><ConfigStatus status={status} repoUrl={webUrl} /></Card>
      {(status.report.unsupported.length > 0 || status.report.skipped.length > 0 || status.report.redacted.length > 0) && (
        <Card>
          <h2 className="mb-2 text-base font-semibold text-fg">Not in the bundle, and why</h2>
          <ul className="space-y-1 text-sm text-fg-muted">
            {status.report.unsupported.map((u) => <li key={u.component}><span className="font-medium text-fg">{u.component}</span>: {u.reason}</li>)}
            {status.report.skipped.map((s) => <li key={`${s.kind}:${s.id}`}><span className="font-mono text-xs text-fg">{s.kind}:{s.id}</span>: {s.reason}</li>)}
            {status.report.redacted.map((r, i) => <li key={i} className="text-warning-strong"><span className="font-mono text-xs">{r.item}</span> {r.path}: looked like a {r.pattern}, exported as [redacted]</li>)}
          </ul>
        </Card>
      )}
      <Card>
        <h2 className="mb-1 text-base font-semibold text-fg">The site and Git</h2>
        <p className="mb-4 text-sm text-fg-muted">A deployment imports crewconfig/ on its own (the site repository&apos;s deploy workflow); a change made here is kept until it is written to Git. {mode === "commit" ? "Changes are committed to the branch." : "Changes open a pull request."}</p>
        {ready ? <RepoSync configured={configured} mode={mode} /> : <p className="text-sm text-fg-muted">Needs migration 0042.</p>}
      </Card>
    </div>
  );
}

function History({ ready, items }: { ready: boolean; items: SyncRecord[] }) {
  if (!ready) return <Card><p className="text-sm text-fg-muted">Needs migration 0042.</p></Card>;
  if (!items.length) return <Card><p className="text-sm text-fg-muted">No import or export yet.</p></Card>;
  return (
    <Table head={<tr><th className={th}>When</th><th className={th}>What</th><th className={th}>Revision</th><th className={th}>Result</th><th className={th}>By</th><th className={th}><span className="sr-only">Actions</span></th></tr>}>
      {items.map((s) => {
        const counts = (s.summary.counts ?? {}) as Record<string, number>;
        const applied = (s.summary.applied ?? {}) as Record<string, number>;
        return (
          <tr key={s.id}>
            <td className={td}><Ago iso={s.createdAt} /></td>
            <td className={td}>{syncLabel(s)}{s.policy && <span className="block text-xs text-fg-subtle">conflicts: {s.policy}</span>}</td>
            <td className={`${td} font-mono text-xs`}>{s.revision ? (s.url ? <a className="underline" href={s.url} target="_blank" rel="noreferrer">{s.revision.slice(0, 12)}</a> : s.revision.slice(0, 12)) : "—"}</td>
            <td className={`${td} text-xs`}>
              {s.error ? <span className="text-danger [overflow-wrap:anywhere]">{s.error.split("\n").slice(0, 3).join(" · ")}</span> : Object.keys(applied).length ? Object.entries(applied).map(([k, n]) => `${n} ${k}`).join(", ") : ["create", "update", "conflict", "error"].filter((a) => counts[a]).map((a) => `${counts[a]} ${a}`).join(", ") || "no change"}
            </td>
            <td className={`${td} text-xs`}>{s.actor ?? "—"}</td>
            <td className={td}>{s.hasSnapshot && s.status === "applied" && <RollbackButton id={s.id} when={new Date(s.createdAt).toLocaleString()} />}</td>
          </tr>
        );
      })}
    </Table>
  );
}
