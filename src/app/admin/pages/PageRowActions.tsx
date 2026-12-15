"use client";

import { useRouter } from "next/navigation";
import { RowActions } from "@/components/admin/RowActions";
import { deletePageAction, restorePageAction, trashPageAction } from "./actions";

/** A page's own actions in the Pages list: a line of links from 640px, one "More" button on a phone (RowActions, D-335). */
export function PageRowActions({ slug, title, trash }: { slug: string; title: string; trash: boolean }) {
  const router = useRouter();
  async function run(action: (s: string) => Promise<{ ok: boolean; error?: string }>, confirm: string) {
    if (!window.confirm(confirm)) return;
    const r = await action(slug);
    if (!r.ok) window.alert(r.error);
    router.refresh();
  }
  return (
    <RowActions
      name={title}
      actions={
        trash
          ? [
              { label: "Restore", onClick: () => void run(restorePageAction, `Restore /${slug}?`) },
              { label: "Delete permanently", danger: true, onClick: () => void run(deletePageAction, `Permanently delete /${slug}? This cannot be undone.`) },
            ]
          : [
              { label: "Edit", href: `/admin/pages/${slug}` },
              { label: "View ↗", href: `/${slug}`, external: true },
              { label: "Trash", danger: true, onClick: () => void run(trashPageAction, `Move /${slug} to the trash? Its URL returns “not found” until restored.`) },
            ]
      }
    />
  );
}
