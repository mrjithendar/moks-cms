/**
 * moks-rag's models in moks-cms (Settings → Editorial calendar → ML & retrieval, the moks-rag card; docs/RAG.md "Models"):
 * rag-api's model registry, read live, and what the admin routes /api/admin/rag/models/* make of rag-api's errors.
 * rag-api decides everything (moks-rag docs/ML.md); moks-cms only shows it, sets overrides and asks for runs, with
 * the Hybrid RAG token, whose access rule in rag-api needs "ml".
 */
import { SeoApiError } from "@/lib/seo-intel/http";
import { mlModels, RagError, type RagConfig, type RagMlModels } from "./client";
import { currentRagConfig } from "./sync";

export type RagMlState =
  | { status: "off" }
  | { status: "ok"; data: RagMlModels }
  | { status: "error"; error: string; forbidden: boolean };

/** The registry for the card: one try (10 s at most), so a rag-api that is down does not hold the page. */
export async function loadRagMl(): Promise<RagMlState> {
  const cfg = await currentRagConfig();
  if (!cfg) return { status: "off" };
  try {
    return { status: "ok", data: await mlModels(cfg, { retries: 0 }) };
  } catch (error) {
    const e = error instanceof RagError ? error : new RagError((error as Error)?.message || "unexpected error", null, true);
    return { status: "error", error: e.message, forbidden: e.status === 403 };
  }
}

export const NOT_CONFIGURED = "Hybrid RAG is not configured (Settings → Editorial calendar → Hybrid RAG).";
export const NEEDS_ML = 'This site\'s rag-api token needs "ml" in its access rule (moks-rag deploy/k8s/rag-api/rag-api.yaml).';

/** The configured rag-api, or 503. */
export async function requireRag(): Promise<RagConfig> {
  const cfg = await currentRagConfig();
  if (!cfg) throw new SeoApiError(NOT_CONFIGURED, 503, "rag_off");
  return cfg;
}

/** rag-api's error as the admin API answers it: its 404/422 as they are, its 403 as our misconfiguration (502), the rest 503. */
export function ragFailure(error: unknown): Error {
  if (!(error instanceof RagError)) return error as Error;
  if (error.status === 404 || error.status === 422) return new SeoApiError(error.message, error.status, "rag_rejected");
  if (error.status === 403) return new SeoApiError(`${error.message}. ${NEEDS_ML}`, 502, "rag_forbidden");
  return new SeoApiError(error.message, 503, "rag_unavailable");
}
