import { RuntimeSettings } from "@/components/admin/RuntimeSettings";
import { SeeAlso } from "@/components/admin/SettingsParts";
import { Card, StatusPill } from "@/components/admin/ui";
import { visionModel } from "@/lib/media-gen/alt-text";

/**
 * Editorial → Editorial Settings → Writing → Images → AI alt text (D-132): the vision model alias (a runtime setting), and what LiteLLM says about
 * it, so an admin sees whether Suggest alt text can work before anyone presses it.
 */
export default async function MediaAltTextSection() {
  const vm = await visionModel();
  return (
    <>
      {await RuntimeSettings({ ids: ["media-alt-text"], layout: "section" })}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-fg">The model now</h3>
          <StatusPill status={vm.ok ? "configured" : "not configured"} />
        </div>
        <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
          <dt className="text-fg-subtle">LiteLLM alias</dt>
          <dd className="break-all font-mono text-xs">{vm.alias ?? "—"}</dd>
          <dt className="text-fg-subtle">Model behind it</dt>
          <dd className="break-all">{vm.ok ? (vm.model ?? "—") : "—"}</dd>
          <dt className="text-fg-subtle">Reads images</dt>
          <dd>{vm.ok ? "Yes: its model info says supports_vision" : "No, or not known"}</dd>
        </dl>
        {!vm.ok && <p className="mt-3 text-sm text-fg-muted">{vm.reason}</p>}
      </Card>
      <SeeAlso href="/admin/media/alt-text">Media → Alt text suggestions: the review queue</SeeAlso>
    </>
  );
}
