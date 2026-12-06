"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Button, Field, Select, Textarea } from "@/components/ui/form";
import type { JsonSchema, SkillPreview } from "@/lib/seo-agent/client";
import { ConfirmDialog } from "./ConfirmDialog";

/**
 * The registry skill controls on AI & automation → Skills → a skill (D-183). Each change goes through a confirmation with
 * a reason, then /api/admin/crewai/skills/{name} (admins only, same origin, audit-logged in the web app and in the
 * agent's skill audit trail). Nothing here edits a skill's text: it is package files in the SEO agent's image.
 */

type ApiError = { error?: string; issues?: string[]; reference?: string };
const message = (d: ApiError) => [d.error ?? "Something went wrong.", ...(d.issues ?? [])].join(" ") + (d.reference ? ` (ref ${d.reference})` : "");

async function post<T>(skill: string, body: Record<string, unknown>): Promise<{ ok: boolean; data: T & ApiError }> {
  try {
    const res = await fetch(`/api/admin/crewai/skills/${skill}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { ok: res.ok, data: (await res.json().catch(() => ({}))) as T & ApiError };
  } catch {
    return { ok: false, data: { error: "Network error." } as T & ApiError };
  }
}

function useAction(skill: string) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const run = async (body: Record<string, unknown>, done: string): Promise<boolean> => {
    setBusy(true);
    setResult(null);
    const r = await post(skill, body);
    setBusy(false);
    setResult(r.ok ? { ok: true, text: done } : { ok: false, text: message(r.data) });
    if (r.ok) router.refresh();
    return r.ok;
  };
  return { busy, result, run };
}

function Result({ result }: { result: { ok: boolean; text: string } | null }) {
  if (!result) return null;
  return <p role={result.ok ? "status" : "alert"} className={`text-sm ${result.ok ? "text-fg-muted" : "text-danger"}`}>{result.text}</p>;
}

function ReasonField({ id, value, onChange, required }: { id: string; value: string; onChange: (v: string) => void; required: boolean }) {
  return (
    <Field label="Reason" htmlFor={id} optional={!required} hint="Kept in the audit trail.">
      <Textarea id={id} rows={2} maxLength={500} value={value} required={required} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

/** Enable or disable a skill for every agent. Disabling needs a reason. */
export function SkillActiveToggle({ skill, active, valid }: { skill: string; active: boolean; valid: boolean }) {
  const { busy, result, run } = useAction(skill);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const id = useId();
  const deactivate = active;
  return (
    <div className="space-y-2">
      <Button type="button" size="sm" variant={deactivate ? "danger" : "primary"} disabled={!valid && !deactivate} onClick={() => setOpen(true)}>
        {deactivate ? "Disable for every agent" : "Enable"}
      </Button>
      <Result result={result} />
      <ConfirmDialog
        open={open}
        title={deactivate ? `Disable ${skill}?` : `Enable ${skill}?`}
        confirmLabel={deactivate ? "Disable" : "Enable"}
        tone={deactivate ? "danger" : "primary"}
        busy={busy}
        onCancel={() => setOpen(false)}
        onConfirm={() => {
          if (deactivate && reason.trim().length < 3) return;
          void run({ action: deactivate ? "deactivate" : "activate", ...(reason.trim() ? { reason: reason.trim() } : {}) }, deactivate ? "Disabled. Runs from now on leave it out." : "Enabled. Runs from now on load it.").then((ok) => ok && (setOpen(false), setReason("")));
        }}
      >
        <p>{deactivate ? "No agent gets this skill until it is enabled again, assigned or not. Runs already going keep what they loaded." : "Every agent it is assigned to gets it from the next run."}</p>
        <ReasonField id={`${id}-reason`} value={reason} onChange={setReason} required={deactivate} />
      </ConfirmDialog>
    </div>
  );
}

/** Assign, take away or reset one skill for one agent. */
export function SkillAssignmentButtons({ skill, agent, state, valid }: { skill: string; agent: string; state: "git" | "admin" | "removed" | "none"; valid: boolean }) {
  const { busy, result, run } = useAction(skill);
  const [confirm, setConfirm] = useState<"assign" | "unassign" | "reset" | null>(null);
  const [reason, setReason] = useState("");
  const id = useId();
  const has = state === "git" || state === "admin";
  const titles = { assign: `Assign ${skill} to ${agent}?`, unassign: `Take ${skill} away from ${agent}?`, reset: `Reset ${skill} for ${agent} to the Git default?` };
  const texts = {
    assign: "The agent gets this skill from its next run, over skill_assignments.yaml.",
    unassign: "The agent stops getting this skill from its next run, over skill_assignments.yaml.",
    reset: "The change made here is dropped: skill_assignments.yaml decides again.",
  };
  const labels = { assign: "Assign", unassign: "Take away", reset: "Reset to Git default" };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {has ? (
        <Button type="button" size="sm" variant="secondary" onClick={() => setConfirm("unassign")}>Take away</Button>
      ) : (
        <Button type="button" size="sm" variant="secondary" disabled={!valid} onClick={() => setConfirm("assign")}>Assign</Button>
      )}
      {(state === "admin" || state === "removed") && <Button type="button" size="sm" variant="ghost" onClick={() => setConfirm("reset")}>Reset to Git default</Button>}
      <Result result={result} />
      <ConfirmDialog
        open={confirm !== null}
        title={confirm ? titles[confirm] : ""}
        confirmLabel={confirm ? labels[confirm] : ""}
        tone={confirm === "unassign" ? "danger" : "primary"}
        busy={busy}
        onCancel={() => setConfirm(null)}
        onConfirm={() => confirm && void run({ action: confirm, agent, ...(reason.trim() ? { reason: reason.trim() } : {}) }, "Saved. It applies from the agent's next run.").then((ok) => ok && (setConfirm(null), setReason("")))}
      >
        {confirm && <p>{texts[confirm]}</p>}
        <ReasonField id={`${id}-reason`} value={reason} onChange={setReason} required={false} />
      </ConfirmDialog>
    </div>
  );
}

/** A starting input for an agent: its required fields, empty, from its input schema. */
export function skeleton(schema: JsonSchema | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of schema?.required ?? []) {
    const p = schema?.properties?.[k];
    const t = Array.isArray(p?.type) ? p.type[0] : p?.type;
    out[k] = t === "array" ? [] : t === "object" || p?.$ref ? {} : t === "integer" || t === "number" ? 0 : t === "boolean" ? false : "";
  }
  return out;
}

/** Preview what an agent would be given of the skill (no model call), or test it on one agent with a typed input. */
export function SkillPreviewTest({ skill, agents, valid }: { skill: string; agents: { ref: string; name: string; schema?: JsonSchema }[]; valid: boolean }) {
  const router = useRouter();
  const id = useId();
  const [agent, setAgent] = useState(agents[0]?.ref ?? "");
  const [preview, setPreview] = useState<SkillPreview | null>(null);
  const [input, setInput] = useState(() => JSON.stringify(skeleton(agents[0]?.schema), null, 2));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"preview" | "test" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);

  const choose = (ref: string) => {
    setAgent(ref);
    setPreview(null);
    setInput(JSON.stringify(skeleton(agents.find((a) => a.ref === ref)?.schema), null, 2));
  };
  const doPreview = async () => {
    setBusy("preview");
    setError(null);
    const r = await post<{ preview?: SkillPreview }>(skill, { action: "preview", agent });
    setBusy(null);
    if (r.ok && r.data.preview) setPreview(r.data.preview);
    else setError(message(r.data));
  };
  const parsed = (): Record<string, unknown> | null => {
    try {
      const v: unknown = JSON.parse(input || "{}");
      return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const doTest = async () => {
    const body = parsed();
    if (!body) {
      setError("The input must be one JSON object.");
      setConfirm(false);
      return;
    }
    setBusy("test");
    setError(null);
    const r = await post<{ runId?: string }>(skill, { action: "test", agent, input: body, ...(note.trim() ? { note: note.trim() } : {}) });
    setBusy(null);
    setConfirm(false);
    if (r.ok && r.data.runId) router.push(`/admin/crewai/runs/${r.data.runId}`);
    else setError(message(r.data));
  };

  return (
    <div className="space-y-4">
      <Field label="Agent" htmlFor={`${id}-agent`}>
        <Select id={`${id}-agent`} value={agent} onChange={(e) => choose(e.target.value)}>
          {agents.map((a) => <option key={a.ref} value={a.ref}>{a.name} ({a.ref})</option>)}
        </Select>
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="secondary" loading={busy === "preview"} disabled={!agent} onClick={() => void doPreview()}>Preview</Button>
      </div>
      {preview && (
        <div className="space-y-2 rounded-lg border border-line bg-surface-muted p-3 text-sm" aria-live="polite">
          <p className="text-fg">
            {preview.assigned ? "Assigned" : "Not assigned"} · runs now: <strong>{preview.decision.status.replace("_", " ")}</strong>
            {preview.decision.reason ? ` (${preview.decision.reason})` : ""} · {preview.chars.toLocaleString("en")} characters
          </p>
          {preview.block && <pre className="max-h-96 overflow-auto rounded border border-line bg-surface p-2 font-mono text-xs whitespace-pre-wrap text-fg [overflow-wrap:anywhere]">{preview.block}</pre>}
        </div>
      )}
      <Field label="Test input (JSON)" htmlFor={`${id}-input`} hint="The agent's input, checked against its input model before a run starts. Its required fields are filled in empty.">
        <Textarea id={`${id}-input`} rows={10} spellCheck={false} className="font-mono text-sm" value={input} onChange={(e) => setInput(e.target.value)} />
      </Field>
      <Field label="Note" htmlFor={`${id}-note`} optional>
        <Textarea id={`${id}-note`} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <Button type="button" size="sm" variant="primary" disabled={!valid || !agent} loading={busy === "test"} onClick={() => setConfirm(true)}>Test run</Button>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <ConfirmDialog open={confirm} title={`Test ${skill} on ${agent}?`} confirmLabel="Start test run" tone="primary" busy={busy === "test"} onCancel={() => setConfirm(false)} onConfirm={() => void doTest()}>
        <p>The agent runs once with this skill added for that run only, even if it is disabled or not assigned. It calls the model (and costs money) but saves nothing: no assignment, topic, draft or article. The run opens when it starts.</p>
      </ConfirmDialog>
    </div>
  );
}
