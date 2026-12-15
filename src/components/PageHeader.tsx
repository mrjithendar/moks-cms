import type { ReactNode } from "react";
import type { Crumb } from "@/lib/seo/jsonld";
import { Breadcrumbs } from "./Breadcrumbs";
import { Container } from "./Container";

/**
 * Title band used by policies and the author profile. `compact` (D-333) is the one short visible header of the list
 * pages (Blog, News, Projects, topics, tags), About and Search: the title and a short intro in a slim band, with no
 * breadcrumbs (they stay in the JSON-LD), so the list starts on the first screen of a phone.
 */
export function PageHeader({
  title,
  description,
  eyebrow,
  crumbs,
  icon,
  children,
  narrow = false,
  compact = false,
}: {
  title: ReactNode;
  description?: ReactNode;
  eyebrow?: ReactNode;
  crumbs?: Crumb[];
  icon?: ReactNode;
  children?: ReactNode;
  narrow?: boolean;
  compact?: boolean;
}) {
  if (compact) {
    return (
      <div className="border-b border-line bg-surface-muted">
        <Container narrow={narrow} className="py-5 sm:py-8">
          <div className="flex items-start gap-3 sm:gap-4">
            {icon}
            <div className="min-w-0 max-w-3xl">
              {eyebrow && <p className="eyebrow">{eyebrow}</p>}
              <h1 className={`text-heading font-bold text-fg [overflow-wrap:anywhere] sm:text-title ${eyebrow ? "mt-1" : ""}`}>{title}</h1>
              {description && <div className="mt-2 text-[0.9375rem] leading-relaxed text-fg-muted text-pretty max-sm:line-clamp-3 sm:mt-3 sm:text-[1.0625rem]">{description}</div>}
              {children && <div className="mt-4">{children}</div>}
            </div>
          </div>
        </Container>
      </div>
    );
  }
  return (
    <div className="border-b border-line bg-surface-muted">
      <Container narrow={narrow} className="py-10 sm:py-14">
        {crumbs && <Breadcrumbs crumbs={crumbs} />}
        <div className={`flex items-start gap-5 ${crumbs ? "mt-6" : ""}`}>
          {icon}
          <div className="min-w-0 max-w-3xl">
            {eyebrow && <p className="eyebrow">{eyebrow}</p>}
            <h1 className={`text-title font-bold text-fg [overflow-wrap:anywhere] ${eyebrow ? "mt-2" : ""}`}>{title}</h1>
            {description && <div className="mt-4 text-[1.0625rem] leading-relaxed text-fg-muted text-pretty sm:text-lg">{description}</div>}
            {children && <div className="mt-6">{children}</div>}
          </div>
        </div>
      </Container>
    </div>
  );
}
