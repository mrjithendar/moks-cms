import { AgentSettingsGroup } from "@/components/seo/AgentSettingsGroup";
import { loadAgentSettings } from "@/lib/seo-agent/settings-client";

/**
 * Settings → Integrations → Embeddings provider: the SEO agent's "embeddings" group (Ollama or an embeddings API, its
 * address, key and timeout), in the agent's own settings store. It was a card of ML & retrieval until D-154; the key is
 * a credential, so it lives with the other connections now.
 */
export default async function EmbeddingsSection() {
  return <AgentSettingsGroup load={await loadAgentSettings()} groupId="embeddings" title="Embeddings" />;
}
