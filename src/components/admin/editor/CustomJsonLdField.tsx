"use client";

import { useMemo, useSyncExternalStore } from "react";
import { Field, Textarea } from "@/components/ui/form";
import { CUSTOM_JSONLD_MAX_BYTES, CUSTOM_JSONLD_TYPES, pageNodeIds, parseCustomJsonLd } from "@/lib/seo/custom-jsonld";

const PLACEHOLDER = `{
  "@type": "HowTo",
  "name": "…",
  "step": [{ "@type": "HowToStep", "text": "…" }]
}`;

/**
 * The post editor's custom JSON-LD (D-130), checked as you type with the rules saving and the page apply
 * (lib/seo/custom-jsonld.ts). The server checks again on save with the site's own address.
 */
export function CustomJsonLdField({ value, onChange, path, canonical }: { value: string | null; onChange: (v: string | null) => void; path: string; canonical: string | null }) {
  const origin = useSyncExternalStore(() => () => {}, () => window.location.origin, () => "");
  const check = useMemo(() => {
    if (!value?.trim()) return null;
    const pageUrl = `${origin}${path}`;
    return parseCustomJsonLd(value, origin ? pageNodeIds({ pageUrl, canonical: canonical || pageUrl, siteUrl: origin }) : undefined);
  }, [value, origin, path, canonical]);
  return (
    <Field
      label="Custom structured data (JSON-LD)"
      optional
      htmlFor="customJsonLd"
      error={check && !check.ok ? check.error : undefined}
      hint={
        check?.ok ? (
          <>Valid: adds {check.types.join(", ")} ({(check.bytes / 1024).toFixed(1)} of {CUSTOM_JSONLD_MAX_BYTES / 1024} KB) as its own JSON-LD beside the article&apos;s. Mark up only what this post shows.</>
        ) : (
          <>schema.org JSON for something this post shows and the site does not describe by itself. Allowed types: {CUSTOM_JSONLD_TYPES.join(", ")}. Up to {CUSTOM_JSONLD_MAX_BYTES / 1024} KB. The article, author, publisher and breadcrumbs are built for you; questions and answers go in an FAQ block in the body (Insert block → FAQ).</>
        )
      }
    >
      <Textarea
        id="customJsonLd"
        rows={6}
        spellCheck={false}
        className="font-mono text-xs"
        placeholder={PLACEHOLDER}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value || null)}
        aria-invalid={check && !check.ok ? true : undefined}
        aria-describedby={check && !check.ok ? "customJsonLd-error" : "customJsonLd-hint"}
      />
    </Field>
  );
}
