import { serializeJsonLd } from "@/lib/seo/jsonld";

/** `custom`: a post's custom JSON-LD (D-130), marked so the live check and the technical audit can tell it apart. */
type Props = { data: Parameters<typeof serializeJsonLd>[0]; custom?: boolean };

export function JsonLd({ data, custom = false }: Props) {
  return <script type="application/ld+json" {...(custom ? { "data-jsonld": "custom" } : {})} dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }} />;
}
