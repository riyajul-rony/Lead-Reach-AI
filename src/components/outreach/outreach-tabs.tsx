"use client";

import Link from "next/link";
import * as nextNavigation from "next/navigation";
import { FileText, MessageSquareReply, Send, Users } from "lucide-react";

export type OutreachTabKey = "campaigns" | "leads" | "replies" | "templates";

export interface OutreachTabItem {
  key: OutreachTabKey;
  id: string;
  label: string;
  href: string;
}

export const OUTREACH_TABS: readonly OutreachTabItem[] = [
  { key: "campaigns", id: "tab-btn-campaigns", label: "Campaigns", href: "/app/outreach" },
  { key: "leads", id: "tab-btn-leads", label: "Leads", href: "/app/outreach/leads" },
  { key: "replies", id: "tab-btn-replies", label: "Inbox & Replies", href: "/app/outreach?tab=replies" },
  { key: "templates", id: "tab-btn-templates", label: "Templates", href: "/app/outreach/templates" },
] as const;

export function resolveActiveOutreachTab(
  pathname: string | null | undefined,
  tabParam: string | null | undefined,
  explicitActiveTab?: OutreachTabKey
): OutreachTabKey {
  if (explicitActiveTab) return explicitActiveTab;
  const path = pathname || "";
  if (path.startsWith("/app/outreach/leads")) return "leads";
  if (path.startsWith("/app/outreach/templates")) return "templates";
  if (path === "/app/outreach" && tabParam === "replies") return "replies";
  return "campaigns";
}

function renderTabIcon(key: OutreachTabKey) {
  switch (key) {
    case "campaigns":
      return <Send size={15} />;
    case "leads":
      return <Users size={15} />;
    case "replies":
      return <MessageSquareReply size={15} />;
    case "templates":
      return <FileText size={15} />;
  }
}

export interface OutreachTabsProps {
  activeTab?: OutreachTabKey;
  campaignsCount?: number;
  leadsCount?: number;
  repliesCount?: number;
  templatesCount?: number;
  onSelectOverviewTab?: (tab: "campaigns" | "replies") => void;
}

/**
 * Unconditional 4-tab navigation bar for Cold Outreach:
 * Campaigns, Leads, Inbox & Replies, Templates (in strict fixed order).
 */
export function OutreachTabs({
  activeTab,
  campaignsCount,
  leadsCount,
  repliesCount,
  templatesCount,
  onSelectOverviewTab,
}: OutreachTabsProps) {
  let pathname = "";
  let currentTabParam: string | null = null;
  try {
    const pathnameHook = (nextNavigation as any).usePathname;
    if (typeof pathnameHook === "function") pathname = pathnameHook() || "";
  } catch {}
  try {
    const searchParamsHook = (nextNavigation as any).useSearchParams;
    const sp = typeof searchParamsHook === "function" ? searchParamsHook() : null;
    currentTabParam = sp?.get?.("tab") ?? null;
  } catch {}
  const resolvedActive = resolveActiveOutreachTab(pathname, currentTabParam, activeTab);

  const countFor = (key: OutreachTabKey): number | undefined => {
    if (key === "campaigns") return campaignsCount;
    if (key === "leads") return leadsCount;
    if (key === "replies") return repliesCount;
    if (key === "templates") return templatesCount;
    return undefined;
  };

  return (
    <nav
      aria-label="Outreach navigation tabs"
      className="flex items-center gap-1 border-b border-border pb-px overflow-x-auto"
      role="tablist"
    >
      {OUTREACH_TABS.map((tab) => {
        const isActive = resolvedActive === tab.key;
        const count = countFor(tab.key);
        const isOverviewTab = tab.key === "campaigns" || tab.key === "replies";

        return (
          <Link
            key={tab.key}
            href={tab.href}
            id={tab.id}
            role="tab"
            aria-selected={isActive}
            onClick={() => {
              if (onSelectOverviewTab && isOverviewTab) {
                onSelectOverviewTab(tab.key as "campaigns" | "replies");
              }
            }}
            className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-all -mb-px whitespace-nowrap ${
              isActive
                ? "border-primary text-primary font-semibold"
                : "border-transparent text-muted hover:text-fg"
            }`}
          >
            {renderTabIcon(tab.key)}
            <span>{tab.label}</span>
            {typeof count === "number" && (tab.key !== "replies" || count > 0) && (
              <span
                className={`ml-1 text-[11px] px-2 py-0.5 rounded-full font-mono ${
                  tab.key === "replies"
                    ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-semibold"
                    : isActive
                      ? "bg-primary/10 text-primary"
                      : "bg-bgSubtle border border-border text-muted"
                }`}
              >
                {count}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
