import Image from "next/image";
import type { Article } from "@/lib/content";
import type { CategoryInfo } from "@/lib/categories";
import { AI_LABEL } from "@/lib/media-gen/labels";
import { toneFor } from "./categoryStyle";
import { CategoryIcon, SparkIcon } from "./icons";

/**
 * A post's cover: the selected image (16:9 crop around its focal point, optimised AVIF/WebP at the
 * width `sizes` asks for, lazy unless `priority`), or a quiet placeholder with the category's glyph
 * so card grids stay uniform when a post has no cover. Only the one above-the-fold LCP card sets
 * `priority` (eager + high fetch priority).
 */
export function CoverImage({
  article,
  category,
  sizes,
  priority = false,
  className = "",
  aspect = "16/9",
}: {
  article: Article;
  category?: CategoryInfo;
  sizes: string;
  priority?: boolean;
  className?: string;
  /** Width/height ratio of the frame (configured in Admin → Appearance → Blog). */
  aspect?: "16/9" | "3/2" | "4/3" | "1/1";
}) {
  const cover = article.frontmatter.featuredImage;
  return (
    <div className={`relative overflow-hidden bg-surface-sunken ${className}`} style={{ aspectRatio: aspect.replace("/", " / ") }}>
      {cover ? (
        <>
          <Image
            src={cover.src}
            alt={cover.alt}
            fill
            sizes={sizes}
            loading={priority ? "eager" : "lazy"}
            fetchPriority={priority ? "high" : undefined}
            className="dim-in-dark object-cover"
            style={{ objectPosition: `${cover.focalX ?? 50}% ${cover.focalY ?? 50}%` }}
          />
          {/* D-143: a cover an image model made says so (lib/media-gen/labels.ts). On cards, where every cover may carry
              it, the mark is compact ("AI" and a spark, the full words for assistive technology and on hover); the
              article page keeps the full label. */}
          {article.coverAiLabel && (
            <span
              title={`${AI_LABEL} image`}
              className="pointer-events-none absolute bottom-2 left-2 inline-flex items-center gap-0.5 rounded bg-black/55 px-1 py-px text-[10px] font-semibold leading-4 tracking-wide text-white/95 backdrop-blur-sm"
            >
              <SparkIcon className="h-2.5 w-2.5" aria-hidden="true" />
              <span aria-hidden="true">AI</span>
              <span className="sr-only">{AI_LABEL} image</span>
            </span>
          )}
        </>
      ) : (
        <div className={`absolute inset-0 flex items-center justify-center ring-0 ${toneFor(category?.tone ?? "slate")}`} aria-hidden="true">
          <CategoryIcon name={category?.icon ?? "layers"} className="h-10 w-10 opacity-70" />
        </div>
      )}
    </div>
  );
}
