import Link from "next/link";
import { AdminHeader } from "@/components/admin/ui";
import { WorkflowBoard } from "@/components/crewai/WorkflowBoard";
import { workflowBoard } from "@/lib/editorial/workflows";

export const dynamic = "force-dynamic";
export const metadata = { title: "Workflows" };

/**
 * AI & automation → Workflows (D-183): the editorial workflows' board. Since D-312 the same board opens AI & Automation
 * → Flows (/admin/crewai/flows#editorial-workflows), the one place for flows; this address stays until the menu's
 * clean-up redirects it there.
 */
export default async function WorkflowsPage() {
  const board = await workflowBoard();
  return (
    <>
      <AdminHeader
        title="Workflows"
        description="The editorial workflows from topic discovery to publication and performance: when each last ran and how it went, when it runs next, and what failed. Run, retry or cancel here; open a run for its steps, logs and agents. The same list opens Flows."
        actions={<>
          <Link href="/admin/crewai/flows#editorial-workflows" className="text-sm font-medium text-fg-muted hover:text-fg hover:underline">Flows</Link>
          <Link href="/admin/crewai/runs" className="text-sm font-medium text-fg-muted hover:text-fg hover:underline">All runs</Link>
        </>}
      />
      <WorkflowBoard board={board} />
    </>
  );
}
