import Link from "@/components/admin/AdminLink";
import { buttonClass } from "@/components/ui/form";

export type HeaderAction = { label: string; href: string; variant?: "primary" | "secondary" | "ghost" };

/**
 * A page header's actions (UI plan phase 5, D-337). From 640px every one is a button, as before. On a phone the primary
 * one stays a full button and the rest fold under one "More" button that opens them in place as 44px rows, so the
 * header takes one line instead of two or three. Plain `<details>`: no script, and it works before the page hydrates.
 */
export function HeaderActions({ primary, more }: { primary: HeaderAction; more: HeaderAction[] }) {
  return (
    <>
      <div className="hidden flex-wrap gap-2 sm:flex">
        {more.map((a) => (
          <Link key={a.href} href={a.href} className={buttonClass(a.variant ?? "ghost")}>{a.label}</Link>
        ))}
        <Link href={primary.href} className={buttonClass("primary")}>{primary.label}</Link>
      </div>
      <div className="flex w-full flex-wrap items-start gap-2 sm:hidden">
        <Link href={primary.href} className={buttonClass("primary")}>{primary.label}</Link>
        {more.length > 0 && (
          <details className="group relative">
            <summary className={`${buttonClass("secondary")} list-none [&::-webkit-details-marker]:hidden`}>
              More <span aria-hidden="true" className="ml-1 text-fg-subtle transition-transform group-open:rotate-180">⌄</span>
            </summary>
            <div role="group" aria-label="More actions" className="absolute left-0 z-20 mt-2 grid min-w-56 divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface shadow-lg">
              {more.map((a) => (
                <Link key={a.href} href={a.href} className="flex min-h-11 items-center px-3 text-sm font-medium text-fg hover:bg-surface-muted">{a.label}</Link>
              ))}
            </div>
          </details>
        )}
      </div>
    </>
  );
}
