import "server-only";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { audit } from "./audit";
import { SOCIAL_PROVIDERS, socialProviderConfig, type SocialProvider } from "./auth-providers";
import { broadcastInvalidate, onInvalidate } from "./cache-bus";
import { INDEXNOW_KEY_PATTERN, resetIndexNowKeyCache, type StoredIndexNow } from "./indexnow-key";
import type { Actor } from "./posts";
import { PostError } from "./posts";
import { seal, unseal, type Sealed } from "./secrets";

/**
 * Integrations an admin manages in Admin → Settings: social sign-in (Google, GitHub) and IndexNow. Secrets are sealed
 * with SETTINGS_ENCRYPTION_KEY and never sent back to the browser. Image and video generation have no settings here
 * since D-112: their models and keys are LiteLLM's (lib/media-gen).
 *
 * Precedence: once a provider has been saved in the admin, that entry wins (including "disabled"); until then the
 * deployment's environment variables (GOOGLE_CLIENT_ID…) are used.
 */
const KEY = "integrations";

type StoredProvider = { enabled: boolean; clientId: string; clientSecret: Sealed | null };
type Stored = { social: Partial<Record<SocialProvider, StoredProvider>>; indexNow: StoredIndexNow | null };

const EMPTY: Stored = { social: {}, indexNow: null };
let cached: Promise<Stored> | null = null;
onInvalidate("integrations", () => {
  cached = null;
  resetIndexNowKeyCache();
});

async function readStored(): Promise<Stored> {
  cached ??= (async () => {
    const db = await getDb();
    const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, KEY));
    const v = (row?.value as Partial<Stored> | undefined) ?? {};
    return { social: v.social ?? {}, indexNow: v.indexNow ?? null };
  })().catch((err) => {
    cached = null;
    throw err;
  });
  return cached;
}

async function write(next: Stored, actorId: string) {
  const db = await getDb();
  await db
    .insert(schema.setting)
    .values({ key: KEY, value: next, updatedBy: actorId })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value: next, updatedBy: actorId, updatedAt: new Date() } });
  broadcastInvalidate("integrations");
}

function adminOnly(actor: Actor) {
  if (actor.role !== "admin") throw new PostError("Only admins can manage integrations.", 403);
}

// --- Social sign-in ----------------------------------------------------------------------------

/** The environment as Better Auth's provider helpers read it, with admin-saved providers overriding it. */
async function effectiveEnv(): Promise<Record<string, string | undefined>> {
  const stored = await readStored().catch(() => EMPTY);
  const env: Record<string, string | undefined> = { ...process.env };
  for (const p of SOCIAL_PROVIDERS) {
    const s = stored.social[p];
    if (!s) continue;
    const prefix = p.toUpperCase();
    env[`${prefix}_CLIENT_ID`] = s.enabled ? s.clientId : undefined;
    env[`${prefix}_CLIENT_SECRET`] = s.enabled && s.clientSecret ? unseal(s.clientSecret) : undefined;
  }
  return env;
}

/** Providers shown on the sign-in page and in Account → Connected accounts. */
export async function activeProviders(): Promise<SocialProvider[]> {
  const env = await effectiveEnv();
  return SOCIAL_PROVIDERS.filter((p) => env[`${p.toUpperCase()}_CLIENT_ID`]?.trim() && env[`${p.toUpperCase()}_CLIENT_SECRET`]?.trim());
}

/** Better Auth `socialProviders` built from the effective configuration. */
export async function activeSocialProviderConfig() {
  return socialProviderConfig(await effectiveEnv());
}

export type ProviderSummary = { provider: SocialProvider; source: "admin" | "env" | "none"; enabled: boolean; clientId: string; hasSecret: boolean };

export async function socialSummary(): Promise<ProviderSummary[]> {
  const stored = await readStored();
  return SOCIAL_PROVIDERS.map((provider) => {
    const s = stored.social[provider];
    if (s) return { provider, source: "admin", enabled: s.enabled, clientId: s.clientId, hasSecret: Boolean(s.clientSecret) };
    const prefix = provider.toUpperCase();
    const id = process.env[`${prefix}_CLIENT_ID`]?.trim() ?? "";
    const env = Boolean(id && process.env[`${prefix}_CLIENT_SECRET`]?.trim());
    return { provider, source: env ? "env" : "none", enabled: env, clientId: env ? id : "", hasSecret: env };
  });
}

const providerInput = z.object({
  enabled: z.boolean(),
  clientId: z.string().trim().max(300).regex(/^[\w.\-]*$/, "The client ID has characters a client ID never contains."),
  clientSecret: z.string().trim().max(500).default(""),
});

export async function saveSocialProvider(actor: Actor, provider: SocialProvider, raw: unknown) {
  adminOnly(actor);
  if (!SOCIAL_PROVIDERS.includes(provider)) throw new PostError("Unknown provider.");
  const parsed = providerInput.safeParse(raw);
  if (!parsed.success) throw new PostError("Check the client ID and secret.", 400, parsed.error.issues.map((i) => i.message));
  const stored = await readStored();
  const before = stored.social[provider];
  const clientSecret = parsed.data.clientSecret ? seal(parsed.data.clientSecret) : (before?.clientSecret ?? null);
  if (parsed.data.enabled && (!parsed.data.clientId || !clientSecret)) throw new PostError("A client ID and a client secret are required to turn this provider on.");
  await write({ ...stored, social: { ...stored.social, [provider]: { enabled: parsed.data.enabled, clientId: parsed.data.clientId, clientSecret } } }, actor.id);
  await audit(actor, "integrations.social", provider, { enabled: parsed.data.enabled, secretChanged: Boolean(parsed.data.clientSecret) });
}

/** Forget the admin entry so the environment variables (if any) apply again. */
export async function resetSocialProvider(actor: Actor, provider: SocialProvider) {
  adminOnly(actor);
  const stored = await readStored();
  const social = { ...stored.social };
  delete social[provider];
  await write({ ...stored, social }, actor.id);
  await audit(actor, "integrations.social.reset", provider);
}

// --- IndexNow ---------------------------------------------------------------------------------

export type IndexNowSummary = { source: "admin" | "env" | "none"; enabled: boolean; key: string | null };

export async function indexNowSummary(): Promise<IndexNowSummary> {
  const env = process.env.INDEXNOW_KEY?.trim();
  if (env && INDEXNOW_KEY_PATTERN.test(env)) return { source: "env", enabled: true, key: env };
  const s = (await readStored()).indexNow;
  return s ? { source: "admin", enabled: s.enabled, key: s.key } : { source: "none", enabled: false, key: null };
}

/** Turn IndexNow on or off. The first time it is turned on, a random 32-character key is generated (kept when turned off). */
export async function setIndexNow(actor: Actor, enabled: boolean, opts: { regenerate?: boolean } = {}) {
  adminOnly(actor);
  const stored = await readStored();
  const { randomBytes } = await import("node:crypto");
  const key = !stored.indexNow?.key || opts.regenerate ? randomBytes(16).toString("hex") : stored.indexNow.key;
  await write({ ...stored, indexNow: { enabled, key } }, actor.id);
  resetIndexNowKeyCache();
  await audit(actor, opts.regenerate ? "integrations.indexnow.key" : "integrations.indexnow", undefined, { enabled });
}
