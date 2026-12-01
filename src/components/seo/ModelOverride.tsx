"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/**
 * auto / force rule / force model for one model kind: PUT `endpoint` (default the SEO models',
 * /api/admin/seo/models/{kind}) with { override }, and `collection` for a model per collection (moks-rag's).
 * `name` is what the select is called for screen readers (default the kind).
 */
export function ModelOverride({ kind, value, endpoint, collection, name }: { kind: string; value: "auto" | "rule" | "model"; endpoint?: string; collection?: string; name?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <label className="inline-flex max-w-full flex-wrap items-center gap-2 text-sm text-fg-muted">
      Use
      <select
        className="min-h-8 min-w-0 max-w-full rounded-md border border-line-strong bg-surface px-2 text-sm text-fg"
        value={value}
        disabled={busy}
        aria-label={`Override for ${name ?? kind}`}
        onChange={async (e) => {
          setBusy(true);
          setErr(null);
          const body = collection === undefined ? { override: e.target.value } : { override: e.target.value, collection };
          const res = await fetch(endpoint ?? `/api/admin/seo/models/${kind}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
          setBusy(false);
          if (!res?.ok) setErr("Could not save.");
          else router.refresh();
        }}
      >
        <option value="auto">auto (activation rule)</option>
        <option value="rule">force the rule</option>
        <option value="model">force the model</option>
      </select>
      {err && <span className="text-xs text-red-700 dark:text-red-300">{err}</span>}
    </label>
  );
}
