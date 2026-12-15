import { redirect } from "next/navigation";
import { workflowsAddress } from "@/lib/legacy-ai-addresses";

export const dynamic = "force-dynamic";

/** AI & automation → Workflows (D-183) is the Editorial workflows section of Flows since D-312: its address opens it there. */
export default async function WorkflowsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  redirect(workflowsAddress(await searchParams));
}
