"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Pause,
  Play,
  Mail,
  Sparkles,
  RefreshCw,
  Search,
  CheckCircle2,
  AlertTriangle,
  UserX,
  Eye,
  MousePointer,
  ChevronRight,
  Layers,
  Send,
  Clock,
  ShieldCheck,
  Trash2,
  Copy,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { DuplicateCampaignDialog } from "@/components/outreach/duplicate-campaign-dialog";
import { formatSendingScheduleSummary } from "@/lib/sending-window";
import { summarizeSendingInterval } from "@/lib/sending-interval";

export interface CampaignDetail {
  campaign: any;
  stats: {
    total: number;
    queued: number;
    sent: number;
    dispatched?: number;
    initialSent?: number;
    replied: number;
    bounced: number;
    unsubscribed: number;
    failed: number;
    needs_review?: number;
    opened?: number;
    clicked?: number;
    replyRate: string;
    bounceRate: string;
    unsubscribeRate?: string;
    openRate?: string;
    clickRate?: string;
  };
  senderAccounts: any[];
  recipients: any[];
  steps?: any[];
  variantStats?: any[];
  waitingStatus?: {
    waitingSummary: string | null;
    reasonCode?: string;
    nextResumeLabel?: string;
  } | null;
  followUpBlockStatus?: {
    blocked: boolean;
    reason: string | null;
    errorMessage: string | null;
    blockedAccounts?: Array<{ id: string; from_email: string; reason: string }>;
  } | null;
}

export function CampaignDetailClient({
  campaignId,
  initialData,
}: {
  campaignId: string;
  initialData: CampaignDetail;
}) {
  const router = useRouter();
  const [data, setData] = useState<CampaignDetail>(initialData);
  const [actionLoading, setActionLoading] = useState(false);
  const [retryLoading, setRetryLoading] = useState(false);
  const [retryNotice, setRetryNotice] = useState<string | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [duplicateDialogOpen, setDuplicateDialogOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Recipient table filters
  const [recipientFilter, setRecipientFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");

  const fetchCampaign = async () => {
    try {
      const res = await fetch(`/api/v1/outreach/campaigns/${campaignId}`);
      const json = await res.json();
      if (res.ok && json.data) {
        setData(json.data);
      }
    } catch {
      // keep existing data
    }
  };

  useEffect(() => {
    // Poll every 10 seconds if campaign is actively running
    if (data.campaign?.status === "running") {
      const interval = setInterval(() => {
        fetchCampaign();
      }, 10000);
      return () => clearInterval(interval);
    }
  }, [campaignId, data.campaign?.status]);

  const handleStatusChange = async (newStatus: string) => {
    setActionLoading(true);
    setRetryNotice(null);
    try {
      const res = await fetch(`/api/v1/outreach/campaigns/${campaignId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
      });
      if (res.ok) {
        await fetchCampaign();
      } else {
        const json = await res.json().catch(() => ({}));
        setRetryNotice(json.error || "Failed to update campaign status.");
      }
    } finally {
      setActionLoading(false);
    }
  };

  const handleRetryFailed = async () => {
    setRetryLoading(true);
    setRetryNotice(null);
    try {
      const res = await fetch(`/api/v1/outreach/campaigns/${campaignId}/retry`, {
        method: "POST",
      });
      const json = await res.json();
      if (res.ok) {
        setRetryNotice(json.message || "Failed leads successfully re-queued.");
        await fetchCampaign();
      } else {
        setRetryNotice(json.error || "Failed to retry leads.");
      }
    } catch {
      setRetryNotice("Network error trying to re-queue leads.");
    } finally {
      setRetryLoading(false);
    }
  };

  const handleDeleteCampaign = async () => {
    if (data.campaign?.status === "running") {
      setRetryNotice("Pause this campaign before deleting it.");
      return;
    }
    setDeleting(true);
    setRetryNotice(null);
    try {
      const res = await fetch(`/api/v1/outreach/campaigns/${campaignId}`, {
        method: "DELETE",
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.error || "Failed to delete campaign");
      }
      setDeleteDialogOpen(false);
      router.push("/app/outreach");
      router.refresh();
    } catch (err: any) {
      setRetryNotice(err?.message || "Failed to delete campaign.");
      setDeleteDialogOpen(false);
    } finally {
      setDeleting(false);
    }
  };

  const { campaign, stats, senderAccounts, recipients, steps = [], variantStats = [] } = data;
  const isRunning = campaign.status === "running";
  const isPaused = campaign.status === "paused";
  const isDraft = campaign.status === "draft";
  const isCompleted = campaign.status === "completed";

  // Filter recipients
  const filteredRecipients = recipients.filter((r) => {
    if (recipientFilter !== "all" && r.status !== recipientFilter) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      const matchEmail = (r.email || "").toLowerCase().includes(q);
      const matchName = (r.name || "").toLowerCase().includes(q);
      const matchCompany = (r.company || "").toLowerCase().includes(q);
      return matchEmail || matchName || matchCompany;
    }
    return true;
  });

  const dispatchedCount = stats.dispatched ?? stats.sent;
  const initialSentCount = stats.initialSent ?? stats.sent;
  const progressPct =
    stats.total > 0 ? Math.min(100, Math.round((initialSentCount / stats.total) * 100)) : 0;

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-muted mb-2">
            <Link href="/app/outreach" className="hover:text-fg transition-colors flex items-center gap-1">
              <ArrowLeft size={13} /> All Campaigns
            </Link>
            <span>/</span>
            <span className="text-fg font-medium">{campaign.name}</span>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-bold text-fg">{campaign.name}</h1>
            <Badge
              variant={
                isRunning
                  ? "success"
                  : isPaused
                  ? "warning"
                  : isCompleted
                  ? "accent"
                  : "neutral"
              }
              size="sm"
              className="uppercase font-mono text-[10px]"
            >
              {campaign.status}
            </Badge>
            <Badge variant="neutral" size="sm" className="font-mono text-[10px] uppercase">
              {campaign.mode === "ai" ? "AI Powered" : "Template"}
            </Badge>
            {data.followUpBlockStatus?.blocked && (
              <Badge variant="danger" size="sm" dot>
                Follow-ups Blocked
              </Badge>
            )}
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-2.5 flex-wrap">
          {((stats.failed || 0) > 0 || (stats.needs_review || 0) > 0 || recipients.some(r => r.status === "failed" || r.status === "needs_review")) && (
            <Button
              variant="secondary"
              size="sm"
              onClick={handleRetryFailed}
              disabled={retryLoading}
              icon={<RefreshCw size={13} className={retryLoading ? "animate-spin" : ""} />}
            >
              Retry / Reschedule Leads ({recipients.filter(r => r.status === "failed" || r.status === "needs_review").length})
            </Button>
          )}

          <Link href={`/app/followup/${campaign.id}`}>
            <Button variant="secondary" size="sm" icon={<Layers size={13} />}>
              Follow-up Sequence ({steps.length})
            </Button>
          </Link>

          {isRunning && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => handleStatusChange("paused")}
              disabled={actionLoading}
              icon={<Pause size={13} />}
            >
              Pause Campaign
            </Button>
          )}

          {(isPaused || isDraft) && (
            <Button
              variant="primary"
              size="sm"
              onClick={() => handleStatusChange("running")}
              disabled={actionLoading}
              icon={<Play size={13} />}
            >
              {isDraft ? "Launch Campaign" : "Resume Campaign"}
            </Button>
          )}

          <Button
            variant="secondary"
            size="sm"
            onClick={() => setDuplicateDialogOpen(true)}
            disabled={actionLoading}
            icon={<Copy size={13} />}
          >
            Duplicate
          </Button>

          <Button
            variant="danger"
            size="sm"
            onClick={() => setDeleteDialogOpen(true)}
            disabled={actionLoading}
            icon={<Trash2 size={13} />}
            title={isRunning ? "Pause campaign first to delete" : "Delete this campaign"}
          >
            Delete
          </Button>
        </div>
      </div>

      {retryNotice && (
        <div className="p-3 text-xs rounded-lg border border-primary/20 bg-primary/10 text-fg flex items-center justify-between">
          <span>{retryNotice}</span>
          <button onClick={() => setRetryNotice(null)} className="text-muted hover:text-fg font-bold">
            ×
          </button>
        </div>
      )}

      {isRunning && data.waitingStatus?.waitingSummary && (
        <div className="px-3.5 py-2.5 text-xs rounded-lg border border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300 flex items-center gap-2">
          <Clock size={14} className="shrink-0 text-amber-600 dark:text-amber-400" />
          <span className="font-medium">{data.waitingStatus.waitingSummary}</span>
        </div>
      )}

      {data.followUpBlockStatus?.blocked && (
        <div
          role="alert"
          className="px-4 py-3 text-xs rounded-lg border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 space-y-1.5"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap font-semibold">
            <span className="flex items-center gap-2">
              <AlertTriangle size={14} className="shrink-0 text-rose-500" />
              Follow-up Steps Blocked (Saved Steps Preserved)
            </span>
            <Link href="/app/email-accounts" className="underline">
              Fix in Email Accounts →
            </Link>
          </div>
          <p className="leading-relaxed">
            {data.followUpBlockStatus.errorMessage ||
              "Cannot use follow-up steps because sender account does not support reply detection. Fix the IMAP connection in Email Accounts and run Test to enable follow-ups and stop-on-reply."}
          </p>
          <p className="text-[11px] opacity-90">
            Initial emails continue sending normally, saved follow-up steps are not deleted, and follow-ups will resume automatically once the mailbox IMAP check succeeds.
          </p>
        </div>
      )}

      {/* Analytics Tile Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="rounded-xl border border-border bg-surface p-4">
          <span className="text-[10px] uppercase text-muted font-bold block">Total Leads</span>
          <div className="text-2xl font-bold text-fg mt-1">{stats.total}</div>
          <span className="text-[10px] text-muted">{stats.queued} Queued</span>
        </div>

        <div className="rounded-xl border border-border bg-surface p-4">
          <span className="text-[10px] uppercase text-muted font-bold block">Dispatched</span>
          <div className="text-2xl font-bold text-fg mt-1">{dispatchedCount}</div>
          <span className="text-[10px] text-primary font-medium">{progressPct}% Complete</span>
        </div>

        <div className="rounded-xl border border-border bg-surface p-4">
          <span className="text-[10px] uppercase text-muted font-bold block">Replies</span>
          <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">
            {stats.replied}
          </div>
          <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold">
            {stats.replyRate}% Reply Rate
          </span>
        </div>

        <div className="rounded-xl border border-border bg-surface p-4">
          <span className="text-[10px] uppercase text-muted font-bold block">Bounces</span>
          <div className="text-2xl font-bold text-danger mt-1">{stats.bounced}</div>
          <span className="text-[10px] text-muted">{stats.bounceRate}% Bounce</span>
        </div>

        <div className="rounded-xl border border-border bg-surface p-4">
          <span className="text-[10px] uppercase text-muted font-bold block">Unique Opens</span>
          <div className="text-2xl font-bold text-fg mt-1">{stats.opened || 0}</div>
          <span className="text-[10px] text-muted">
            {stats.openRate ? `${stats.openRate}% Rate` : "Pixel off"}
          </span>
        </div>

        <div className="rounded-xl border border-border bg-surface p-4">
          <span className="text-[10px] uppercase text-muted font-bold block">Unsubscribed</span>
          <div className="text-2xl font-bold text-muted mt-1">{stats.unsubscribed}</div>
          <span className="text-[10px] text-muted">
            {stats.unsubscribeRate ? `${stats.unsubscribeRate}% Rate` : "Auto-Suppressed"}
          </span>
        </div>
      </div>

      {/* A/B Test Variant Performance (shown when variants exist) */}
      {variantStats.length > 0 && (
        <div className="rounded-xl border border-border bg-surface p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-fg">A/B Test Variant Performance</h2>
            <span className="text-xs text-muted">Deterministic weighted split</span>
          </div>
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-left text-xs">
              <thead className="bg-bgSubtle border-b border-border text-muted font-medium">
                <tr>
                  <th className="py-2 px-3">Step / Variant</th>
                  <th className="py-2 px-3">Subject</th>
                  <th className="py-2 px-3">Weight</th>
                  <th className="py-2 px-3">Sent</th>
                  <th className="py-2 px-3">Opened</th>
                  <th className="py-2 px-3">Clicked</th>
                  <th className="py-2 px-3">Replied</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {variantStats.map((v: any) => (
                  <tr key={v.id} className="hover:bg-surfaceHover">
                    <td className="py-2 px-3 font-medium text-fg">
                      Step {v.step_no} &bull; Variant {v.label}
                      {!v.is_active && (
                        <Badge variant="neutral" size="sm" className="ml-2 text-[10px]">
                          Archived
                        </Badge>
                      )}
                    </td>
                    <td className="py-2 px-3 text-muted max-w-[220px] truncate">
                      {v.subject_template || "Default"}
                    </td>
                    <td className="py-2 px-3 text-muted font-mono">{v.weight}%</td>
                    <td className="py-2 px-3 font-semibold text-fg">{v.sent}</td>
                    <td className="py-2 px-3 text-muted">
                      {v.opened} ({v.openRate}%)
                    </td>
                    <td className="py-2 px-3 text-muted">
                      {v.clicked} ({v.clickRate}%)
                    </td>
                    <td className="py-2 px-3 text-emerald-600 dark:text-emerald-400 font-semibold">
                      {v.replied} ({v.replyRate}%)
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Funnel Progress Visualizer */}
      <div className="rounded-xl border border-border bg-surface p-5 space-y-3.5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-fg flex items-center gap-2">
            <Layers size={15} className="text-primary" /> Multi-Step Campaign Funnel
          </h2>
          <span className="text-xs text-muted">
            Window:{" "}
            <strong className="text-fg">
              {formatSendingScheduleSummary({
                timezone: campaign.timezone,
                startHour: campaign.send_window?.startHour,
                endHour: campaign.send_window?.endHour,
                daysOfWeek: campaign.days_of_week,
              })}
            </strong>{" "}
            &bull; Interval:{" "}
            {summarizeSendingInterval(senderAccounts || [], {
              jitter_min_sec: campaign.jitter_min_sec,
              jitter_max_sec: campaign.jitter_max_sec,
            }).displayText}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 pt-1">
          {/* Step 0 */}
          <div className="p-3.5 rounded-lg border border-border bg-bgSubtle space-y-1">
            <span className="text-[10px] font-bold uppercase text-muted">Step 0 &bull; Initial Outreach</span>
            <div className="text-lg font-bold text-fg">
              {initialSentCount} <span className="text-xs font-normal text-muted">/ {stats.total} delivered</span>
            </div>
            <p className="text-[11px] text-muted truncate">
              {campaign.subject_template || "AI Personalized subject"}
            </p>
          </div>

          {/* Follow-up Steps */}
          {steps.map((st: any, idx: number) => {
            const stepDelivered = Number(st.sent_count ?? 0);
            return (
              <div key={st.id || idx} className="p-3.5 rounded-lg border border-border bg-bgSubtle space-y-1">
                <span className="text-[10px] font-bold uppercase text-muted">
                  Step {st.step_no} &bull; +{st.delay_days} Days
                </span>
                <div className="text-lg font-bold text-fg">
                  {stepDelivered} <span className="text-xs font-normal text-muted">delivered</span>
                </div>
                <p className="text-[11px] text-muted truncate">
                  {st.subject_template || "Threaded reply"}
                </p>
              </div>
            );
          })}

          {/* Outcomes */}
          <div className="p-3.5 rounded-lg border border-emerald-500/20 bg-emerald-500/5 space-y-1">
            <span className="text-[10px] font-bold uppercase text-emerald-600 dark:text-emerald-400">
              Stop-on-Reply Outcome
            </span>
            <div className="text-lg font-bold text-emerald-600 dark:text-emerald-400">
              {stats.replied} <span className="text-xs font-normal text-muted">responses</span>
            </div>
            <p className="text-[11px] text-muted">Follow-ups stopped automatically</p>
          </div>
        </div>
      </div>

      {/* Rotating Inboxes Details */}
      <div className="rounded-xl border border-border bg-surface p-5 space-y-3.5">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-fg flex items-center gap-2">
              <Mail size={15} className="text-muted" /> Sender Inboxes Rotating ({senderAccounts.length})
            </h2>
            <p className="text-xs text-muted">
              Traffic is automatically round-robined with a strict hard cap of 25 emails / hour per inbox.
            </p>
          </div>
          <Link href="/app/email-accounts">
            <Button variant="ghost" size="sm">
              Manage Inboxes
            </Button>
          </Link>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {senderAccounts.map((acc: any) => (
            <div key={acc.id} className="rounded-lg border border-border bg-bgSubtle p-3.5 space-y-2">
              <div className="flex items-start justify-between">
                <div>
                  <div className="font-medium text-xs text-fg truncate max-w-[180px]">{acc.label}</div>
                  <div className="text-[11px] text-muted font-mono">{acc.from_email}</div>
                </div>
                <Badge variant={acc.status === "active" ? "success" : "warning"} size="sm">
                  {acc.status}
                </Badge>
              </div>
              <div className="border-t border-border pt-2 flex items-center justify-between text-[11px] text-muted">
                <span>Speed Cap:</span>
                <strong className="text-fg">{Math.min(acc.hourly_limit || 25, 25)}/hr</strong>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Recipient Logs Table */}
      <div className="rounded-xl border border-border bg-surface p-5 space-y-4">
        {/* Table Toolbar */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-fg">
              Recipient Activity Logs ({filteredRecipients.length})
            </h2>
            <p className="text-xs text-muted">Real-time delivery status, thread IDs, opens, and responses.</p>
          </div>

          <div className="flex items-center gap-2">
            {/* Search Box */}
            <div className="relative min-w-[200px]">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
              <input
                type="text"
                placeholder="Search leads..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-border bg-bgSubtle text-fg placeholder:text-muted focus:outline-hidden focus:border-primary"
              />
            </div>
          </div>
        </div>

        {/* Status Filter Tabs */}
        <div className="flex items-center gap-1 p-1 bg-bgSubtle border border-border rounded-lg text-xs overflow-x-auto">
          {["all", "queued", "sent", "replied", "bounced", "failed", "needs_review", "unsubscribed"].map((tab) => (
            <button
              key={tab}
              onClick={() => setRecipientFilter(tab)}
              className={`px-3 py-1.5 rounded-md font-medium capitalize transition-colors ${
                recipientFilter === tab ? "bg-surface text-fg shadow-xs" : "text-muted hover:text-fg"
              }`}
            >
              {tab === "needs_review" ? "needs review" : tab}
            </button>
          ))}
        </div>

        {filteredRecipients.length === 0 ? (
          <div className="py-10 text-center text-xs text-muted border border-dashed border-border rounded-lg">
            No recipients matching the selected filter.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-left text-xs">
              <thead className="bg-bgSubtle border-b border-border text-muted font-medium">
                <tr>
                  <th className="py-2.5 px-3">Recipient</th>
                  <th className="py-2.5 px-3">Company</th>
                  <th className="py-2.5 px-3">Step</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Opens / Clicks</th>
                  <th className="py-2.5 px-3">Dispatched At</th>
                  <th className="py-2.5 px-3">Notes / Error</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredRecipients.map((r: any) => {
                  const getBadgeVariant = (status: string): "success" | "warning" | "danger" | "neutral" => {
                    if (status === "replied") return "success";
                    if (status === "sent") return "success";
                    if (status === "sending") return "warning";
                    if (status === "bounced" || status === "failed") return "danger";
                    if (status === "needs_review") return "danger";
                    return "neutral";
                  };

                  return (
                    <tr key={r.id} className="hover:bg-surfaceHover transition-colors">
                      <td className="py-2.5 px-3 font-medium text-fg">
                        <div>{r.email}</div>
                        {r.name && <div className="text-[11px] text-muted font-normal">{r.name}</div>}
                      </td>
                      <td className="py-2.5 px-3 text-muted">{r.company || "—"}</td>
                      <td className="py-2.5 px-3 text-muted font-mono">
                        {r.current_step === 0 ? "Initial" : `Step ${r.current_step}`}
                      </td>
                      <td className="py-2.5 px-3">
                        <Badge variant={getBadgeVariant(r.status)} size="sm" className="uppercase text-[10px]">
                          {r.status}
                        </Badge>
                      </td>
                      <td className="py-2.5 px-3 text-muted">
                        <div className="flex items-center gap-2">
                          <span className="flex items-center gap-1" title="Opens">
                            <Eye size={12} className={r.open_count > 0 ? "text-primary" : "text-muted"} />
                            {r.open_count || 0}
                          </span>
                          <span className="flex items-center gap-1" title="Clicks">
                            <MousePointer size={12} className={r.click_count > 0 ? "text-primary" : "text-muted"} />
                            {r.click_count || 0}
                          </span>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-muted">
                        {r.sent_at ? new Date(r.sent_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : "—"}
                      </td>
                      <td className="py-2.5 px-3 text-muted max-w-[200px] truncate">
                        {r.error || (r.replied_at ? "Replied to outreach thread" : "—")}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Duplicate Campaign Dialog */}
      {duplicateDialogOpen && (
        <DuplicateCampaignDialog
          campaign={{ id: campaign.id, name: campaign.name }}
          onClose={() => setDuplicateDialogOpen(false)}
        />
      )}

      {/* Delete Campaign Confirmation Dialog */}
      <Dialog
        open={deleteDialogOpen}
        onClose={() => {
          if (!deleting) setDeleteDialogOpen(false);
        }}
        title={`Delete "${campaign.name}"`}
        description={
          isRunning
            ? "This campaign is currently running. Pause it first before deleting."
            : "This hides the campaign from your campaigns list and analytics, and cancels all scheduled sends and follow-ups."
        }
        confirmLabel={isRunning ? undefined : deleting ? "Deleting..." : "Delete Campaign"}
        confirmVariant="danger"
        loading={deleting}
        onConfirm={isRunning ? undefined : handleDeleteCampaign}
      >
        <div className="space-y-3 text-xs">
          {isRunning ? (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-amber-800 dark:text-amber-300 space-y-2">
              <p className="font-medium">
                A running campaign must be paused first before it can be deleted.
              </p>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={<Pause size={13} />}
                loading={actionLoading}
                onClick={() => handleStatusChange("paused")}
              >
                Pause Campaign Now
              </Button>
            </div>
          ) : (
            <div className="rounded-lg border border-border bg-bgSubtle p-3 text-muted space-y-1">
              <p>
                • All queued initial sends and scheduled follow-ups will be cancelled immediately.
              </p>
              <p>
                • Send logs, unsubscribe/suppression records, and quota history stay intact.
              </p>
            </div>
          )}
        </div>
      </Dialog>
    </div>
  );
}
