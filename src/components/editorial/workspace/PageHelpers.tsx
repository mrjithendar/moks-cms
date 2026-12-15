"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { buttonClass } from "@/components/ui/form";
import { PIPELINE_GROUP_STATUS } from "@/lib/editorial/calendar-address-keys";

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
    // Editorial → Pipeline's groups (#attention, #review…), from its old address (D-313).
    const group = PIPELINE_GROUP_STATUS[window.location.hash.slice(1)];
    if (group) {
      const q = new URLSearchParams(window.location.search);
      if (!q.has("status")) {
        q.set("status", group);
        router.replace(`${window.location.pathname}?${q.toString()}#list-h`);
      }
      return;
    }
    // A section from its old page's address (Results, D-313; Discovery, Review, Promotion, D-314) or a link: open it.
    const section = window.location.hash.slice(1);
    if (["results", "discovery", "run", "review-queue", "promotion"].includes(section)) {
      const el = document.getElementById(section === "run" ? "discovery" : section);
      if (el instanceof HTMLDetailsElement) el.open = true;
      return;
    }
    const m = /^#item-([0-9a-f-]{36})$/i.exec(window.location.hash);
    if (!m) return;
    const q = new URLSearchParams(window.location.search);
    q.set("open", `c:${m[1]!.toLowerCase()}`);
    if (!q.has("status")) q.set("status", "all");
    router.replace(`${window.location.pathname}?${q.toString()}#row-c-${m[1]!.toLowerCase()}`);
  }, [router]);
  return null;
}
