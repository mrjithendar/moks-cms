"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { NavItem } from "@/lib/admin-menu";

/**
 * The menu's pages for this person (their role, the modules that are set up), as app/admin/layout.tsx decides them,
 * for what inside a page lists pages too: the ⌘K palette (lib/admin-palette.ts). One list, so the two never differ.
 */
const AdminMenuItems = createContext<{ items: NavItem[]; seoAgent: boolean }>({ items: [], seoAgent: false });

export function AdminMenuProvider({ items, seoAgent, children }: { items: NavItem[]; seoAgent: boolean; children: ReactNode }) {
  return <AdminMenuItems.Provider value={{ items, seoAgent }}>{children}</AdminMenuItems.Provider>;
}

export const useAdminMenu = () => useContext(AdminMenuItems);
