import Image, { getImageProps } from "next/image";
import type { Banner, ImageRef } from "@/lib/site-config/schema";

/** Below this width the mobile crop is shown (Tailwind's `sm`, 640px). */
const MOBILE_MEDIA = "(max-width: 639.98px)";

const fit = (image: ImageRef) => (image.fit === "contain" ? "object-contain" : "object-cover");
const position = (image: ImageRef) => ({ objectPosition: `${image.focalX}% ${image.focalY}%` });

function Layer({ image, sizes, priority }: { image: ImageRef; sizes: string; priority: boolean }) {
  return (
    <Image
      src={image.src}
      alt={image.decorative ? "" : image.alt}
      aria-hidden={image.decorative || undefined}
      fill
      sizes={sizes}
      loading={priority ? "eager" : "lazy"}
      fetchPriority={priority ? "high" : undefined}
      className={fit(image)}
      style={position(image)}
    />
  );
}

/**
 * Desktop image with a mobile crop, as one <picture> (art direction): the browser downloads only the image for
 * the current width. Two <Image>s hidden with CSS would both download when eager (a hidden eager image still loads).
 */
function ArtDirected({ desktop, mobile, sizes, priority }: { desktop: ImageRef; mobile: ImageRef; sizes: string; priority: boolean }) {
  const common = { fill: true, loading: priority ? ("eager" as const) : ("lazy" as const), fetchPriority: priority ? ("high" as const) : undefined };
  const { props: m } = getImageProps({ ...common, src: mobile.src, alt: "", sizes: "100vw" });
  const { props: d } = getImageProps({ ...common, src: desktop.src, alt: desktop.decorative ? "" : desktop.alt, sizes });
  // The <img> carries the desktop image; the <source> swaps in the mobile crop below 640px. Fit and focal point
  // follow the image actually shown, so the mobile crop's settings apply on phones.
  return (
    <picture>
      <source media={MOBILE_MEDIA} srcSet={m.srcSet} sizes={m.sizes} />
      <img
        {...d}
        alt={d.alt}
        aria-hidden={desktop.decorative || undefined}
        className={`banner-art ${fit(desktop)}`}
        style={{ ...d.style, ...position(desktop), ["--mobile-position" as string]: `${mobile.focalX}% ${mobile.focalY}%` }}
        data-mobile-fit={mobile.fit === "contain" ? "contain" : "cover"}
      />
    </picture>
  );
}

/**
 * A configured background image (desktop, optional mobile crop below 640px) with its overlay, filling the
 * nearest positioned ancestor. Images go through next/image (responsive AVIF/WebP variants from our media).
 */
export function BannerBackground({ banner, priority = false, sizes = "100vw" }: { banner: Banner; priority?: boolean; sizes?: string }) {
  if (!banner.desktop) return null;
  return (
    <div className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
      {banner.mobile ? (
        <ArtDirected desktop={banner.desktop} mobile={banner.mobile} sizes={sizes} priority={priority} />
      ) : (
        <Layer image={banner.desktop} sizes={sizes} priority={priority} />
      )}
      <div className="absolute inset-0" style={{ backgroundColor: banner.overlayColor, opacity: banner.overlayOpacity / 100 }} aria-hidden="true" />
    </div>
  );
}
