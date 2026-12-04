import Image from "next/image";
import type { ComponentProps } from "react";
import { resolveImage } from "@/lib/media";
import { AI_LABEL, aiLabels } from "@/lib/media-gen/labels";

const frame = "my-8 h-auto w-full rounded-xl border border-line";

/** Shown in place of media that cannot be loaded, so the reader still gets its description. */
export function MediaUnavailable({ label, kind = "Image" }: { label?: string; kind?: string }) {
  return (
    <span role="img" aria-label={label ? `${kind} unavailable: ${label}` : `${kind} unavailable`} className="my-8 flex min-h-24 items-center justify-center rounded-xl border border-dashed border-line-strong bg-surface-muted p-4 text-center text-sm text-fg-subtle">
      {kind} unavailable{label ? `: ${label}` : ""}
    </span>
  );
}

/**
 * Markdown images (`![alt](/images/x.png)` or uploaded `/media/<id>/x.png`) rendered through next/image:
 * intrinsic size (no layout shift), AVIF/WebP at the width the layout needs (srcset + sizes) and
 * native lazy loading. SVGs are served as-is (scaled by CSS) since they are already resolution-independent.
 */
export async function ContentImage({ src, alt = "", title }: ComponentProps<"img">) {
  const image = typeof src === "string" ? await resolveImage(src) : undefined;
  // Remote images are never loaded (no third-party requests); missing ones show their alt text.
  if (!image) return <MediaUnavailable label={alt} />;
  // D-143: an image an image model made carries a small "AI-generated" label (lib/media-gen/labels.ts).
  const labelled = image.aiGenerated === true && (await aiLabels());
  const picture = (
    <Image
      src={image.src}
      alt={alt}
      title={title}
      width={image.width}
      height={image.height}
      sizes="(min-width: 1024px) 768px, 100vw"
      loading="lazy"
      unoptimized={image.svg}
      className={labelled ? "h-auto w-full rounded-xl border border-line" : frame}
    />
  );
  if (!labelled) return picture;
  // Spans (display: block), not divs: Markdown images sit inside paragraphs.
  return (
    <span className="relative my-8 block">
      {picture}
      <span className="pointer-events-none absolute bottom-2 left-2 rounded bg-black/70 px-2 py-0.5 text-xs font-medium text-white">{AI_LABEL}</span>
    </span>
  );
}
