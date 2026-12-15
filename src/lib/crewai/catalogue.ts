import "server-only";
import { crewCatalogue, flowCatalogue, type AgentCrew, type AgentFlow } from "../seo-agent/client";
import { syncFromAgent } from "./catalog";

/**
 * The agent's catalogues change only when the agent is deployed, yet the Flows pages asked for them on every visit
 * (up to 8 s each while the agent is busy) and then rewrote one row per flow. Each process now keeps the last answer:
 * fresh for a minute, then served at once while a new copy is fetched in the background. "Agent off" (null) is kept
 * only 15 s, so a page notices soon when it is back. Tests always fetch.
 */
const FRESH_MS = 60_000;
const DOWN_MS = 15_000;

// Each admin page is its own server bundle with its own copy of this module, so the remembered answers live on
// globalThis (D-323): one fetch per process, not one per page, and Flows syncs once per pod, not once per page.
type Memo = { last?: { at: number; value: unknown }; pending: Promise<unknown> | null };
const STATE_KEY = Symbol.for("jithendar.agentCatalogue");
function shared(): { memos: Record<string, Memo>; syncedFlows: string } {
  const g = globalThis as unknown as Record<symbol, { memos: Record<string, Memo>; syncedFlows: string } | undefined>;
  return (g[STATE_KEY] ??= { memos: {}, syncedFlows: "" });
}

function remembered<T>(name: string, load: () => Promise<T>): () => Promise<T | null> {
  const memo = (): Memo => (shared().memos[name] ??= { pending: null });
  const fetchNow = (): Promise<T | null> => {
    const m = memo();
    return (m.pending ??= load()
      .catch(() => null)
      .then((value) => {
        m.last = { at: Date.now(), value };
        m.pending = null;
        return value;
      })) as Promise<T | null>;
  };
  return async () => {
    if (process.env.NODE_ENV === "test") return load().catch(() => null);
    const last = memo().last as { at: number; value: T | null } | undefined;
    const age = last ? Date.now() - last.at : Infinity;
    if (last && age < (last.value === null ? DOWN_MS : FRESH_MS)) return last.value;
    if (last && last.value !== null) {
      void fetchNow(); // stale: answer with it now, refresh behind the page
      return last.value;
    }
    return fetchNow();
  };
}

const flowsOnce = remembered("flows", async () => new Map((await flowCatalogue()).items.map((f) => [f.name, f])));
const crewsOnce = remembered("crews", async () => (await crewCatalogue()).items);

/** The agent's flow catalogue by name, or null while the agent is off (pages still render from the database). */
export async function agentFlows(): Promise<Map<string, AgentFlow> | null> {
  return flowsOnce();
}

/** The agent's crews (code defaults), or null while the agent is off. */
export async function agentCrews(): Promise<AgentCrew[] | null> {
  return crewsOnce();
}

/**
 * Add the agent's code flows to the catalogue (syncFromAgent) when the list differs from the one this process last
 * synced; the same list again would only rewrite the same rows.
 */
export async function syncAgentFlows(flows: AgentFlow[] | null): Promise<void> {
  if (!flows) return;
  const key = JSON.stringify(flows.map((f) => [f.name, f.label, f.description, f.categories, f.start, f.crews]));
  if (process.env.NODE_ENV !== "test" && key === shared().syncedFlows) return;
  await syncFromAgent(flows, null).catch(() => 0);
  shared().syncedFlows = key;
}
