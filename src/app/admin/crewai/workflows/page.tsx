import { AdminHeader } from "@/components/admin/ui";
import { WorkflowBoard } from "@/components/crewai/WorkflowBoard";
import { workflowBoard } from "@/lib/editorial/workflows";

export const dynamic = "force-dynamic";
export const metadata = { title: "Editorial workflows" };

/**
 * AI & automation → Flows → Editorial workflows (D-183): the editorial workflows from topic discovery to publication and
 * performance, stage by stage (components/crewai/WorkflowBoard.tsx). A section of Flows from D-312 to D-317, a page of its
 * own again since, drawn under Flows in the menu; the old anchor on Flows opens it (components/crewai/OldWorkflowsAnchor.tsx).
 */
export default async function WorkflowsPage() {
  const board = await workflowBoard();
  return (
    <>
      <AdminHeader
        breadcrumbs={[{ href: "/admin/crewai/flows", label: "Flows" }]}
        title="Editorial workflows"
        description="From topic discovery to publication and performance: when each last ran and how it went, when it runs next, and what failed. Run, retry or cancel here; open a run for its steps, logs and agents."
      />
      <WorkflowBoard board={board} />
    </>
  );
}
