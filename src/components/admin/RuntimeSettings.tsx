import { saveRuntimeSettings } from "@/app/admin/_actions/runtime-settings";
import { SaveBar } from "@/components/admin/SaveBar";
import { Card, StatusPill } from "@/components/admin/ui";
import { AliasField } from "@/components/seo/AliasPicker";
import { PasswordInput } from "@/components/ui/PasswordInput";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { GROUPS, runtimeSummary, type Field as SettingField, type FieldState } from "@/lib/runtime-settings";
import { toShown } from "@/lib/setting-units";
import { groupStatus, source } from "./runtime-status";

/**
 * The forms for runtime settings (lib/runtime-settings.ts), shown on the page each group belongs to. A value saved
 * here overrides the deployment's environment variable of the same name; an empty field uses the deployment's value.
 *
 * layout "card": the title inside the card (pages whose cards carry their own titles: Storage, Bookings, Payments,
 * Users). layout "section": the title and description above the card (Integrations).
 */
export async function RuntimeSettings({ ids, layout = "card", fold = false }: { ids: string[]; layout?: "card" | "section"; fold?: boolean }) {
  const state = await runtimeSummary();
  const groups = ids.map((id) => {
    const g = GROUPS.find((x) => x.id === id);
    if (!g) throw new Error(`Unknown settings group ${id}`);
    return g;
  });
  return (
    <>
      {groups.map((g) => {
        const form = (
          <form action={saveRuntimeSettings} className="grid gap-4 sm:grid-cols-2">
            <input type="hidden" name="group" value={g.id} />
            {g.fields.map((f) => <Control key={f.env} f={f} s={state[f.env]!} />)}
            <SaveBar label="Save" what={g.title} className="sm:col-span-2" />
          </form>
        );
        const st = groupStatus(g, state);
        const status = <StatusPill status={st} />;
        // fold (UI polish phase 5): a group that is rarely changed shows its fields only on request while every one is
        // at its default; once anything is set they are always shown, so a value in effect is never hidden.
        const body =
          fold && st === "using defaults" ? (
            <details>
              <summary className="cursor-pointer text-sm font-semibold text-fg">Show the {g.fields.length} settings <span className="font-normal text-fg-muted">(all at their defaults)</span></summary>
              <div className="mt-4">{form}</div>
            </details>
          ) : (
            form
          );
        return layout === "section" ? (
          <section key={g.id} id={g.id} aria-labelledby={`${g.id}-title`} className="scroll-mt-24 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <h2 id={`${g.id}-title`} className="text-lg font-semibold text-fg">{g.title}</h2>
                <p className="mt-1 text-sm text-fg-muted">{g.description}</p>
              </div>
              {status}
            </div>
            <Card>{body}</Card>
          </section>
        ) : (
          <section key={g.id} id={g.id} aria-labelledby={`${g.id}-title`} className="scroll-mt-24">
            <Card>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h2 id={`${g.id}-title`} className="font-semibold text-fg">{g.title}</h2>
                {status}
              </div>
              <p className="mb-4 text-sm text-fg-muted">{g.description}</p>
              {body}
            </Card>
          </section>
        );
      })}
    </>
  );
}

function Control({ f, s }: { f: SettingField; s: FieldState }) {
  const id = `f-${f.env}`;
  const hint = (
    <>
      {f.hint && <span className="block">{f.hint}</span>}
      <span className="block text-fg-subtle">{source(f, s)}</span>
    </>
  );
  if (f.type === "boolean") {
    return (
      <label className="flex items-start gap-2 text-sm sm:col-span-2">
        <input type="hidden" name={f.env} value="" />
        <input type="checkbox" name={f.env} value="true" defaultChecked={((s.value || s.fromDeployment) === "true") !== Boolean(f.invert)} className="mt-0.5" />
        <span>
          {f.label}
          <span className="block text-xs text-fg-subtle">{hint}</span>
        </span>
      </label>
    );
  }
  return (
    <div className={f.type === "textarea" ? "sm:col-span-2" : ""}>
      <Field label={f.scale ? `${f.label} (${f.scale.unit})` : f.label} htmlFor={id} hint={hint}>
        {f.alias ? (
          <AliasField id={id} name={f.env} defaultValue={s.value} emptyLabel={`Deployment default${s.fromDeployment ? ` (${s.fromDeployment})` : ""}`} />
        ) : f.type === "secret" ? (
          <PasswordInput id={id} name={f.env} autoComplete="off" />
        ) : f.type === "select" ? (
          <Select id={id} name={f.env} defaultValue={s.value}>
            <option value="">Deployment default{s.fromDeployment ? ` (${s.fromDeployment})` : ""}</option>
            {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        ) : f.type === "textarea" ? (
          <Textarea id={id} name={f.env} rows={4} defaultValue={s.value} className="font-mono text-xs" spellCheck={false} />
        ) : (
          f.scale ? (
            <Input
              id={id}
              name={f.env}
              type="number"
              step="any"
              min={toShown(f, String(f.min))}
              max={toShown(f, String(f.max))}
              defaultValue={toShown(f, s.value)}
              placeholder={s.fromDeployment ? toShown(f, s.fromDeployment) : f.placeholder}
              autoComplete="off"
            />
          ) : (
            <Input id={id} name={f.env} type={f.type === "number" ? "number" : "text"} min={f.min} max={f.max} defaultValue={s.value} placeholder={s.fromDeployment ?? f.placeholder} autoComplete="off" spellCheck={false} />
          )
        )}
      </Field>
      {f.type === "secret" && s.hasSecret && (
        <label className="mt-1.5 flex items-center gap-2 text-xs text-fg-muted">
          <input type="checkbox" name="clear" value={f.env} /> Remove the stored value
        </label>
      )}
    </div>
  );
}
