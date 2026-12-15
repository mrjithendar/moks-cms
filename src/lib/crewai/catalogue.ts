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

function remembered<T>(load: () => Promise<T>): () => Promise<T | null> {
  let last: { at: number; value: T | null } | undefined;
  let pending: Promise<T | null> | null = null;
  const fetchNow = () =>
    (pending ??= load()
      .catch(() => null)
      .then((value) => {
        last = { at: Date.now(), value };
        pending = null;
        return value;
      }));
  return async () => {
    if (process.env.NODE_ENV === "test") return load().catch(() => null);
    const age = last ? Date.now() - last.at : Infinity;
    if (last && age < (last.value === null ? DOWN_MS : FRESH_MS)) return last.value;
    if (last && last.value !== null) {
      void fetchNow(); // stale: answer with it now, refresh behind the page
      return last.value;
    }
    return fetchNow();
  };
}

const flowsOnce = remembered(async () => new Map((await flowCatalogue()).items.map((f) => [f.name, f])));
const crewsOnce = remembered(async () => (await crewCatalogue()).items);

/** The agent's flow catalogue by name, or null while the agent is off (pages still render from the database). */
export async function agentFlows(): Promise<Map<string, AgentFlow> | null> {
  return flowsOnce();
}

/** The agent's crews (code defaults), or null while the agent is off. */
export async function agentCrews(): Promise<AgentCrew[] | null> {
  return crewsOnce();
}

let syncedFlows = "";

/**
 * Add the agent's code flows to the catalogue (syncFromAgent) when the list differs from the one this process last
 * synced; the same list again would only rewrite the same rows.
 */
export async function syncAgentFlows(flows: AgentFlow[] | null): Promise<void> {
  if (!flows) return;
  const key = JSON.stringify(flows.map((f) => [f.name, f.label, f.description, f.categories, f.start, f.crews]));
  if (process.env.NODE_ENV !== "test" && key === syncedFlows) return;
  await syncFromAgent(flows, null).catch(() => 0);
  syncedFlows = key;
}
