"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { Copy } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";

export interface DuplicateCampaignDialogProps {
  campaign: { id: string; name: string } | null;
  onClose: () => void;
}

export function DuplicateCampaignDialog({
  campaign,
  onClose,
}: DuplicateCampaignDialogProps) {
  const router = useRouter();
  const [includeLeads, setIncludeLeads] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleDuplicate = async () => {
    if (!campaign) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/v1/outreach/campaigns/${encodeURIComponent(campaign.id)}/duplicate`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ includeLeads }),
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.data?.campaign?.id) {
        throw new Error(json.error || "Failed to duplicate campaign");
      }

      const d = json.data;
      const qs = new URLSearchParams();
      qs.set("campaign_id", d.campaign.id);
      if (d.excludedLeadsCount > 0) {
        qs.set("excluded_leads", String(d.excludedLeadsCount));
        qs.set("excluded_suppressed", String(d.excludedLeadsBreakdown?.suppressed ?? 0));
        qs.set("excluded_unsubscribed", String(d.excludedLeadsBreakdown?.unsubscribed ?? 0));
        qs.set("excluded_bounced", String(d.excludedLeadsBreakdown?.bounced ?? 0));
      }
      if (d.excludedMailboxesCount > 0) {
        qs.set("excluded_mailboxes", String(d.excludedMailboxesCount));
        const emails = (d.excludedMailboxes || [])
          .map((m: any) => m.email || m.reason)
          .filter(Boolean)
          .slice(0, 5)
          .join(", ");
        if (emails) qs.set("excluded_mailbox_names", emails);
      }

      onClose();
      router.push(`/app/outreach/new?${qs.toString()}`);
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to duplicate campaign.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog
      open={Boolean(campaign)}
      onClose={() => {
        if (!loading) {
          setErrorMsg(null);
          onClose();
        }
      }}
      title={campaign ? `Duplicate "${campaign.name}"` : "Duplicate Campaign"}
      description="Creates a clean draft copy with the same settings, follow-up sequence, templates, A/B variants, and active mailboxes. Sent stats, replies, and send logs are never copied."
      confirmLabel={loading ? "Duplicating..." : "Create Draft & Open Wizard"}
      confirmVariant="primary"
      loading={loading}
      onConfirm={handleDuplicate}
    >
      <div className="space-y-3 text-xs">
        <div className="flex items-center gap-2 rounded-lg border border-border bg-bgSubtle px-3 py-2 text-muted">
          <Copy size={14} className="text-primary shrink-0" />
          <span>
            New draft name:{" "}
            <strong className="text-fg">
              {campaign
                ? campaign.name.startsWith("Copy of ")
                  ? campaign.name
                  : `Copy of ${campaign.name}`
                : ""}
            </strong>
          </span>
        </div>

        <label className="flex items-start gap-2.5 p-3 rounded-lg border border-border bg-surface cursor-pointer select-none">
          <input
            type="checkbox"
            checked={includeLeads}
            onChange={(e) => setIncludeLeads(e.target.checked)}
            className="checkbox checkbox-xs mt-0.5 shrink-0"
          />
          <span className="leading-relaxed text-fg">
            Include leads from original campaign{" "}
            <span className="block text-[11px] text-muted mt-0.5">
              Suppressed, unsubscribed, and hard-bounced recipients are automatically excluded.
            </span>
          </span>
        </label>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-rose-700 dark:text-rose-300"
          >
            {errorMsg}
          </div>
        )}
      </div>
    </Dialog>
  );
}
