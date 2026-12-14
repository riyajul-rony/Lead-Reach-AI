"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, X } from "lucide-react";
import { LocalDateTime } from "@/components/outreach/local-date-time";

export interface HeldNotificationItem {
  id: string;
  type: string;
  title: string;
  body: string | null;
  entityId: string | null;
  createdAt: string;
}

export function InboxFilterBar({
  categories,
  selectedCategory,
  selectedCampaignId,
  campaigns,
  heldNotifications: initialNotifications,
}: {
  categories: readonly string[];
  selectedCategory: string;
  selectedCampaignId: string;
  campaigns: Array<{ id: string; name: string }>;
  heldNotifications: HeldNotificationItem[];
}) {
  const router = useRouter();
  const [notifications, setNotifications] = useState<HeldNotificationItem[]>(initialNotifications);
  const [dismissing, setDismissing] = useState(false);

  const buildUrl = (cat: string, campId: string) => {
    const params = new URLSearchParams();
    if (cat && cat !== "all") params.set("category", cat);
    if (campId && campId !== "all") params.set("campaignId", campId);
    const qs = params.toString();
    return qs ? `/app/replies?${qs}` : "/app/replies";
  };

  const handleDismissNotifications = async (id?: string) => {
    setDismissing(true);
    try {
      await fetch("/api/v1/replies/notifications/dismiss", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(id ? { id } : {}),
      });
      setNotifications((prev) => (id ? prev.filter((n) => n.id !== id) : []));
    } finally {
      setDismissing(false);
    }
  };

  return (
    <div className="space-y-4">
      {notifications.length > 0 && (
        <div
          role="alert"
          className="glass p-4 border-amber-500/40 bg-amber-500/10 space-y-2"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-700 dark:text-amber-300">
              <AlertTriangle size={15} />
              <span>Scheduled Replies Held for Review ({notifications.length})</span>
            </div>
            <button
              type="button"
              disabled={dismissing}
              onClick={() => handleDismissNotifications()}
              className="btn btn-ghost text-xs h-7 px-2"
            >
              Dismiss all
            </button>
          </div>
          <div className="space-y-1.5">
            {notifications.map((n) => (
              <div
                key={n.id}
                className="flex items-start justify-between gap-3 text-xs text-fg/90 rounded-md bg-surface/60 px-3 py-2 border border-border"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="font-medium">{n.title}</div>
                  {n.body && <p className="text-muted text-[11px]">{n.body}</p>}
                  <LocalDateTime
                    value={n.createdAt}
                    className="text-[11px] text-muted block"
                  />
                </div>
                <button
                  type="button"
                  aria-label="Dismiss notification"
                  disabled={dismissing}
                  onClick={() => handleDismissNotifications(n.id)}
                  className="text-muted hover:text-fg p-1 shrink-0"
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        {/* Category Filter Tabs */}
        <div className="flex items-center gap-1.5 flex-wrap">
          {categories.map((cat) => (
            <Link
              key={cat}
              href={buildUrl(cat, selectedCampaignId)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium capitalize transition-colors border ${
                selectedCategory === cat
                  ? "bg-primary text-primaryText border-primary"
                  : "bg-surface text-muted border-border hover:text-fg"
              }`}
            >
              {cat.replace(/_/g, " ")}
            </Link>
          ))}
        </div>

        {/* Campaign Filter */}
        <div className="flex items-center gap-2 shrink-0">
          <label htmlFor="inbox-campaign-filter" className="text-xs text-muted whitespace-nowrap">
            Campaign:
          </label>
          <select
            id="inbox-campaign-filter"
            value={selectedCampaignId}
            onChange={(e) => router.push(buildUrl(selectedCategory, e.target.value))}
            className="input h-8 text-xs min-w-[190px]"
          >
            <option value="all">All Campaigns</option>
            <option value="unmatched">Unmatched Campaign</option>
            {campaigns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      </div>
    </div>
  );
}
