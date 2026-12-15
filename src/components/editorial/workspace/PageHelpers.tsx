"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { buttonClass } from "@/components/ui/form";

/** Header → Add Topic: opens the Add Topic panel (a `<details id="add-item">` on the page) and moves to its title box. */
export function AddTopicButton() {
  return (
    <button
      type="button"
      className={buttonClass("primary")}
      onClick={() => {
        const panel = document.getElementById("add-item") as HTMLDetailsElement | null;
        if (!panel) return;
        panel.open = true;
        panel.scrollIntoView({ behavior: "smooth", block: "start" });
        window.setTimeout(() => panel.querySelector<HTMLInputElement>("input")?.focus(), 250);
      }}
    >
      Add Topic
    </button>
  );
}

/**
 * Links made before the workspace opened an item with `#item-<id>` (emails, alerts, bookmarks): the address now names
 * the record (`?open=c:<id>`), so the row opens with its details. The rest of the address is kept.
 */
export function LegacyItemHash() {
  const router = useRouter();
  useEffect(() => {
    const m = /^#item-([0-9a-f-]{36})$/i.exec(window.location.hash);
    if (!m) return;
    const q = new URLSearchParams(window.location.search);
    q.set("open", `c:${m[1]!.toLowerCase()}`);
    if (!q.has("status")) q.set("status", "all");
    router.replace(`${window.location.pathname}?${q.toString()}#row-c-${m[1]!.toLowerCase()}`);
  }, [router]);
  return null;
}
