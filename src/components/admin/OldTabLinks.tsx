"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { settingsHref, settingsSection } from "@/lib/settings-areas";

/**
 * An old `#tab-<id>` link (AI & SEO's settings were tabs of one page until 2026-11-26) is sent on to that section's
 * address; one that names no section is left alone. Admin settings draws it (it did so before D-169 too).
 */
export function OldTabLinks() {
  const router = useRouter();
  useEffect(() => {
    const old = /^#tab-([a-z0-9-]+)$/.exec(window.location.hash)?.[1];
    const section = old ? settingsSection(old) : undefined;
    if (section) router.replace(settingsHref(section.id));
  }, [router]);
  return null;
}
