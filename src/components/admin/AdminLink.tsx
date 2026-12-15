import NextLink from "next/link";
import type { ComponentProps } from "react";

/**
 * The admin's link (2026-12-15, admin pages answer quickly, part 2). next/link preloads every visible link to a
 * dynamic page by rendering it on the server down to its loading screen, so each admin page sent a request per
 * sidebar entry and per table row (16 menu links, 168 run links on Discovery) and each one re-ran the admin layout
 * (session, menu badges, module states) against a pool of five database connections. Those preloads queued in front
 * of the page the editor actually clicked. Admin links preload nothing unless a caller passes `prefetch` itself.
 */
export default function Link({ prefetch, ...props }: ComponentProps<typeof NextLink>) {
  return <NextLink prefetch={prefetch ?? false} {...props} />;
}
