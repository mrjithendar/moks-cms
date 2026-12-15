import Link from "@/components/admin/AdminLink";
import { SectionHeading, SeeAlso } from "@/components/admin/SettingsParts";
import { Card, StatusPill } from "@/components/admin/ui";
import { Alert, Button, Field, Input, Textarea } from "@/components/ui/form";
import { adminActor } from "@/lib/admin";
import { flash } from "@/lib/flash";
import { mediaCapabilities, presets, savePresets, type KindCapabilities } from "@/lib/media-gen/capabilities";
import { BUILTIN_PRESETS, PRESET_FIELDS, PRESET_LIMITS, type Preset } from "@/lib/media-gen/catalog";
import { settingsHref } from "@/lib/settings-areas";

async function saveMediaPresets(form: FormData) {
  "use server";
  const actor = await adminActor();
  await flash(settingsHref("media-generation"), async () => {
    const ids = form.getAll("preset").map(String);
    const out: Record<string, unknown>[] = [];
    for (const id of ids) {
      if (form.get(`p.${id}.remove`) === "on") continue;
      const builtin = BUILTIN_PRESETS.find((p) => p.id === id);
      if (builtin && form.get(`p.${id}.reset`) === "on") continue;
      out.push({ id, enabled: form.get(`p.${id}.enabled`) === "on", ...Object.fromEntries(PRESET_FIELDS.map((f) => [f, String(form.get(`p.${id}.${f}`) ?? "")])) });
    }
    const newId = String(form.get("new.id") ?? "").trim();
    if (newId) out.push({ id: newId, enabled: true, ...Object.fromEntries(PRESET_FIELDS.map((f) => [f, String(form.get(`new.${f}`) ?? "")])) });
    await savePresets(actor, out);
    return "Style presets saved.";
  });
}

const FIELD_LABEL: Record<(typeof PRESET_FIELDS)[number], string> = {
  label: "Name",
  description: "What it looks like (shown under the choice)",
  style: "Style and medium",
  lighting: "Lighting",
  composition: "Composition",
  palette: "Colour palette",
  details: "Details and finish",
  avoid: "Leave out",
};

function PresetFields({ prefix, value }: { prefix: string; value: Partial<Preset> }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {PRESET_FIELDS.map((f) => (
        <Field key={f} label={FIELD_LABEL[f]} htmlFor={`${prefix}.${f}`}>
          {PRESET_LIMITS[f] > 200 ? (
            <Textarea id={`${prefix}.${f}`} name={`${prefix}.${f}`} rows={2} maxLength={PRESET_LIMITS[f]} defaultValue={value[f] ?? ""} />
          ) : (
            <Input id={`${prefix}.${f}`} name={`${prefix}.${f}`} maxLength={PRESET_LIMITS[f]} defaultValue={value[f] ?? ""} />
          )}
        </Field>
      ))}
    </div>
  );
}

function Model({ title, caps }: { title: string; caps: KindCapabilities<object> }) {
  const controls = (caps.controls ?? {}) as Record<string, unknown>;
  const offered = [
    Array.isArray(controls.sizes) && `sizes ${(controls.sizes as string[]).join(", ")}`,
    typeof controls.maxCount === "number" && `up to ${controls.maxCount} at once`,
    Array.isArray(controls.quality) && controls.quality.length > 0 && `quality ${(controls.quality as string[]).join("/")}`,
    Array.isArray(controls.outputFormat) && controls.outputFormat.length > 0 && `formats ${(controls.outputFormat as string[]).join("/")}`,
    controls.background === true && "transparent background",
    Array.isArray(controls.seconds) && controls.seconds.length > 0 && `lengths ${(controls.seconds as string[]).join("/")} s`,
    controls.reference === true && "reference image",
  ].filter(Boolean);
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-fg">{title}</h3>
        <StatusPill status={caps.enabled ? "configured" : "not configured"} />
      </div>
      <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        <dt className="text-fg-subtle">LiteLLM alias</dt>
        <dd className="break-all font-mono text-xs">{caps.alias ?? "—"}</dd>
        <dt className="text-fg-subtle">Model behind it</dt>
        <dd className="break-all">{caps.model ?? "—"}</dd>
        {caps.enabled && (
          <>
            <dt className="text-fg-subtle">Offers</dt>
            <dd className="break-words">{offered.join("; ")}</dd>
          </>
        )}
      </dl>
      {!caps.enabled && caps.reason && <p className="mt-3 text-sm text-fg-muted">{caps.reason}</p>}
    </Card>
  );
}

/** Editorial → Editorial Settings → Writing → Images → Image & video generation (D-112): what LiteLLM offers, and the style presets. */
export default async function MediaGenerationSection() {
  const [caps, all] = await Promise.all([mediaCapabilities(), presets()]);
  const offered = all.filter((p) => p.enabled).length;
  return (
    <section aria-labelledby="media-generation-title" className="space-y-4">
      <SectionHeading
        id="media-generation-title"
        title="Image & video generation"
        description={
          <>
            Images and videos are made through LiteLLM: this site asks for an alias, and LiteLLM decides the provider and model, holds the keys and the budgets. Nothing about providers is stored here. Limits are under{" "}
            <Link href={settingsHref("media-limits")} className="link">
              Generation limits
            </Link>
            ; the crew that writes prompts and reviews images is AI &amp; automation → Crews → Visual crew.
          </>
        }
      />
      <div className="grid gap-4 lg:grid-cols-2">
        <Model title="Images" caps={caps.image} />
        <Model title="Video" caps={caps.video} />
      </div>
      {/* UI polish phase 5: reference and rarely changed blocks are folded, with what they hold in the summary. */}
      <Card>
        <details>
        <summary className="cursor-pointer font-semibold text-fg">Adding or changing a model</summary>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-fg-muted">
          <li>
            In{" "}
            {caps.litellmUi ? (
              <a className="link" href={caps.litellmUi} target="_blank" rel="noopener">
                LiteLLM&apos;s Admin UI
              </a>
            ) : (
              "LiteLLM's Admin UI"
            )}
            : Models + Endpoints → Add Model, with the alias as the <em>Public Model Name</em>, mode <code>image_generation</code> or <code>video_generation</code>, and allow this site&apos;s key to use it.
          </li>
          <li>
            Extra controls appear only when the model info says so, under <code>media_controls</code>, e.g. <code className="break-all">{'{"sizes": ["1024x1024", "1536x1024"], "quality": ["low", "high"], "background": true}'}</code> (docs/MEDIA_GENERATION.md).
          </li>
        </ol>
        </details>
      </Card>
      <Card>
        <details>
        <summary className="cursor-pointer font-semibold text-fg">
          Style presets <span className="font-normal text-fg-muted">({offered} offered{all.length > offered ? `, ${all.length - offered} off` : ""})</span>
        </summary>
        <p className="mt-2 text-sm text-fg-muted">The crew&apos;s prompt engineer works a preset&apos;s fields into the prompt; without the crew they are added after the words as written.</p>
        <form action={saveMediaPresets} className="mt-4 space-y-2">
          {all.map((p) => (
            <details key={p.id} className="rounded-lg border border-line px-3 py-2">
              <summary className="cursor-pointer text-sm font-medium">
                {p.label}
                {!p.enabled && <span className="ml-2 text-xs text-fg-subtle">(off)</span>}
                {!p.builtin && <span className="ml-2 text-xs text-fg-subtle">(yours)</span>}
              </summary>
              <input type="hidden" name="preset" value={p.id} />
              <div className="mt-3 space-y-3">
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name={`p.${p.id}.enabled`} defaultChecked={p.enabled} /> Offered in the editor
                </label>
                <PresetFields prefix={`p.${p.id}`} value={p} />
                {p.builtin ? (
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name={`p.${p.id}.reset`} /> Back to the built-in text
                  </label>
                ) : (
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" name={`p.${p.id}.remove`} /> Remove this preset
                  </label>
                )}
              </div>
            </details>
          ))}
          <details className="rounded-lg border border-dashed border-line px-3 py-2">
            <summary className="cursor-pointer text-sm font-medium">Add a preset</summary>
            <div className="mt-3 space-y-3">
              <Field label="Id" htmlFor="new.id" hint="Lower-case letters, digits and hyphens, e.g. blueprint.">
                <Input id="new.id" name="new.id" pattern="[a-z0-9][a-z0-9-]{1,39}" />
              </Field>
              <PresetFields prefix="new" value={{}} />
            </div>
          </details>
          <Button type="submit">Save presets</Button>
        </form>
        </details>
      </Card>
      {!caps.image.enabled && <Alert tone="info">Until the image alias exists in LiteLLM, the editors explain what is missing instead of generating.</Alert>}
      <SeeAlso href="/admin/media/generate">Media → Generate: make images and video</SeeAlso>
      <SeeAlso href="/admin/media/generate/history">Media → Generation history: every job, with its stages and results</SeeAlso>
    </section>
  );
}
