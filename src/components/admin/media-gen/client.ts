"use client";

import { useEffect, useRef, useState } from "react";
import type { MediaCapabilities } from "@/lib/media-gen/capabilities";
import type { JobListItem, JobView, OutputView } from "@/lib/media-gen/jobs";

export type { MediaCapabilities, JobView, JobListItem, OutputView };

export const ACTIVE_STATES = ["pending", "queued", "running", "reviewing"];
export const isActive = (s: string) => ACTIVE_STATES.includes(s);
const POLL_MS = 2_500;

/** A JSON call to /api/admin/media-gen; errors carry the server's message (and its list of problems). */
export async function mediaApi<T>(path: string, method: "GET" | "POST" = "GET", body?: unknown): Promise<T> {
  const res = await fetch(`/api/admin/media-gen${path}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string; issues?: string[] };
  if (!res.ok) throw new Error([data.error ?? `Request failed (${res.status}).`, ...(data.issues ?? [])].join(" "));
  return data;
}

/** Image and video options as LiteLLM describes them, asked once when `enabled` first turns true. */
export function useCapabilities(enabled: boolean): { caps: MediaCapabilities | null; error: string | null; reload: () => void } {
  const [caps, setCaps] = useState<MediaCapabilities | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    mediaApi<MediaCapabilities>("/capabilities")
      .then((c) => {
        if (!stop) {
          setCaps(c);
          setError(null);
        }
      })
      .catch((e) => !stop && setError((e as Error).message));
    return () => {
      stop = true;
    };
  }, [enabled, n]);
  return { caps, error, reload: () => setN((x) => x + 1) };
}

/**
 * Follow a job until it ends. The job runs on the server whatever happens here: closing the page or the dialog does
 * not stop it (only Cancel does), and it stays in the history.
 */
export function useJob(id: string | null): { job: JobView | null; error: string | null; refresh: () => void } {
  const [job, setJob] = useState<JobView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const failures = useRef(0);
  const [prevId, setPrevId] = useState(id);
  if (id !== prevId) {
    setPrevId(id);
    setJob(null);
    setError(null);
  }
  useEffect(() => {
    if (!id) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async () => {
      try {
        const j = await mediaApi<JobView>(`/jobs/${id}`);
        if (stop) return;
        failures.current = 0;
        setJob(j);
        setError(null);
        if (isActive(j.status)) timer = setTimeout(poll, POLL_MS);
      } catch (e) {
        if (stop) return;
        failures.current += 1;
        if (failures.current >= 3) setError(`${(e as Error).message} Still trying…`);
        timer = setTimeout(poll, Math.min(POLL_MS * failures.current, 15_000));
      }
    };
    void poll();
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
    };
  }, [id, tick]);
  return { job, error, refresh: () => setTick((t) => t + 1) };
}

export const STATUS_LABEL: Record<string, string> = { pending: "Pending", queued: "Queued", running: "Running", reviewing: "Reviewing", completed: "Completed", failed: "Failed", cancelled: "Cancelled" };

export function bytes(n: number | null | undefined): string {
  if (!n) return "—";
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "—";
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}
