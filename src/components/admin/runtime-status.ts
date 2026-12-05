import type { Field as SettingField, FieldState, Group } from "@/lib/runtime-settings";
import { toShown } from "@/lib/setting-units";

/**
 * "Configured" once any field has a value (here or from the deployment). With none: "Not configured" only for a group
 * that needs a credential (it has a secret field); any other group works on its defaults, and says so.
 */
export function groupStatus(g: Pick<Group, "fields">, state: Record<string, FieldState>): "configured" | "not configured" | "using defaults" {
  const set = g.fields.some((f) => state[f.env]!.value || state[f.env]!.hasSecret || state[f.env]!.fromDeployment || state[f.env]!.secretInDeployment);
  if (set) return "configured";
  return g.fields.some((f) => f.type === "secret") ? "not configured" : "using defaults";
}

/**
 * Where the value in effect comes from: its own line under the field's help, never run on into it ("2097152 = 2 MB
 * Not set."). A field with nothing set uses the built-in default; only a key with nothing set is "No key stored".
 */
export function source(f: Pick<SettingField, "type" | "scale">, s: FieldState): string {
  if (f.type === "secret") return s.hasSecret ? "Stored here (encrypted). Leave empty to keep it." : s.secretInDeployment ? "Set in the deployment. Enter a value here to override it." : "No key stored.";
  if (s.value) return s.fromDeployment ? "Set here (overrides the deployment)." : "Set here.";
  const dep = s.fromDeployment && f.scale ? `${toShown(f, s.fromDeployment)} ${f.scale.unit}` : s.fromDeployment;
  return dep ? `From the deployment: ${dep.length > 60 ? `${dep.slice(0, 60)}…` : dep}` : "Using the default.";
}
