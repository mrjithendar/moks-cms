"use client";

import { useEffect, useState } from "react";
import type { LiveAnalysis } from "@/lib/seo-intel/live-analysis";

/**
 * How long typing must pause before the live SEO analysis runs again: 500 ms, a UI constant (not a setting). The run
 * itself waits for an idle moment of the browser (requestIdleCallback), so it never sits on the keystroke path; a long
 * article takes some 15–25 ms to analyse.
 */
export const ANALYSIS_DEBOUNCE_MS = 500;

type AnalysisModule = typeof import("@/lib/seo-intel/live-analysis");
/** What the editor holds (PostFormValue fits). */
export type AnalysisSource = Parameters<AnalysisModule["editorArticleInput"]>[0];

let loading: Promise<AnalysisModule> | null = null;
/** The analysis and its Markdown parser load on first use, in their own chunk, not with the editor. */
export const loadAnalysis = () => (loading ??= import("@/lib/seo-intel/live-analysis"));

/** Analyse now (the publish dialog: what is in the editor at this moment, not 500 ms ago). */
export async function analyseNow(source: AnalysisSource): Promise<LiveAnalysis> {
  const m = await loadAnalysis();
  return m.analyseArticle(m.editorArticleInput(source));
}

function whenIdle(run: () => void): () => void {
  if (typeof window.requestIdleCallback === "function") {
    const handle = window.requestIdleCallback(run, { timeout: 1000 });
    return () => window.cancelIdleCallback(handle);
  }
  const t = window.setTimeout(run, 0);
  return () => window.clearTimeout(t);
}

/**
 * The live analysis of `source`, recomputed once typing pauses: null until the first run, "failed" when the analysis
 * could not load or run (the editor works on without it).
 */
export function useLiveAnalysis(source: AnalysisSource): LiveAnalysis | "failed" | null {
  const [result, setResult] = useState<LiveAnalysis | "failed" | null>(null);
  useEffect(() => {
    let live = true;
    let cancelIdle = () => {};
    const t = window.setTimeout(() => {
      cancelIdle = whenIdle(() => {
        analyseNow(source).then(
          (r) => live && setResult(r),
          () => live && setResult("failed"),
        );
      });
    }, ANALYSIS_DEBOUNCE_MS);
    return () => {
      live = false;
      window.clearTimeout(t);
      cancelIdle();
    };
  }, [source]);
  return result;
}
