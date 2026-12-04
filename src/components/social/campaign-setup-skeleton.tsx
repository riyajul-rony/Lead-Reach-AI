import React from "react";

export function CampaignSetupSkeleton() {
  return (
    <div className="grid gap-6 lg:grid-cols-3 animate-pulse" aria-label="Loading campaign form">
      <div className="lg:col-span-2 space-y-5">
        <div className="rounded-xl border border-border bg-surface p-5 space-y-4">
          <div className="h-5 w-48 rounded bg-bg-subtle" />
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="h-9 rounded bg-bg-subtle" />
            <div className="h-9 rounded bg-bg-subtle" />
          </div>
        </div>
        <div className="rounded-xl border border-border bg-surface p-5 space-y-4">
          <div className="h-5 w-44 rounded bg-bg-subtle" />
          <div className="h-9 rounded bg-bg-subtle" />
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="h-9 rounded bg-bg-subtle" />
            <div className="h-9 rounded bg-bg-subtle" />
          </div>
        </div>
        <div className="rounded-xl border border-border bg-surface p-5 h-40" />
      </div>
      <div>
        <div className="rounded-xl border border-border bg-surface p-5 h-72" />
      </div>
    </div>
  );
}
