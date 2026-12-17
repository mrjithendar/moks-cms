/**
 * The environment a setting is read from (D-435): `env` when a caller passes one (tests, a job that already read it),
 * otherwise process.env with the values saved in Settings laid over it (lib/runtime-settings.ts effectiveEnv). Readers
 * that took `process.env` by default call this instead, so a switch changed in the admin applies without a deploy.
 * Imported lazily: the reader modules stay free of the database and of `server-only`.
 */
export type Env = Record<string, string | undefined>;

export async function runtimeEnv(env?: Env, opts: { fresh?: boolean } = {}): Promise<Env> {
  if (env) return env;
  const { effectiveEnv } = await import("./runtime-settings");
  return effectiveEnv(opts);
}
