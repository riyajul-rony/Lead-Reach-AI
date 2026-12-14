"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { DateTime } from "luxon";
import {
  ArrowLeft,
  AlertTriangle,
  Building2,
  Calendar,
  Clock,
  Edit3,
  ExternalLink,
  Mail,
  RefreshCw,
  Send,
  ShieldAlert,
  Trash2,
  User,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ReplyCategoryControls } from "@/components/outreach/reply-category-controls";
import { LocalDateTime, LeadLocalTimeBadge } from "@/components/outreach/local-date-time";
import { SandboxedEmailFrame } from "@/components/outreach/sandboxed-email-frame";
import type {
  InboxScheduledReplyItem,
  InboxThreadDetail,
} from "@/server/email/inbox-reply-service";

function toLocalDateTimeInputValue(isoString: string, zone: string): string {
  const dt = DateTime.fromISO(isoString, { zone: "utc" }).setZone(zone);
  if (!dt.isValid) return "";
  return dt.toFormat("yyyy-MM-dd'T'HH:mm");
}

function getDefaultScheduleInputValue(zone: string): string {
  return DateTime.now().setZone(zone).plus({ hours: 1 }).startOf("minute").toFormat("yyyy-MM-dd'T'HH:mm");
}

function isScheduledTimeInPast(dt: DateTime): boolean {
  return dt.toMillis() < Date.now() - 60_000;
}

function getScheduledBadgeVariant(
  status: InboxScheduledReplyItem["status"]
): "success" | "warning" | "danger" | "neutral" | "accent" {
  switch (status) {
    case "scheduled":
      return "accent";
    case "sending":
      return "warning";
    case "held":
      return "warning";
    case "failed":
      return "danger";
    case "sent":
      return "success";
    default:
      return "neutral";
  }
}

export function ReplyConversationClient({
  initialDetail,
}: {
  initialDetail: InboxThreadDetail;
}) {
  const [detail, setDetail] = useState<InboxThreadDetail>(initialDetail);
  const [browserTz, setBrowserTz] = useState<string>(initialDetail.userTimezone || "UTC");

  // Composer state (draft preserved on failure)
  const draftStorageKey = `leadreach:reply-draft:${initialDetail.anchorMessageId}`;
  const [bodyText, setBodyText] = useState<string>("");
  const [mode, setMode] = useState<"now" | "schedule">("now");
  const [scheduleInput, setScheduleInput] = useState<string>("");
  const [sending, setSending] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [composerSuccess, setComposerSuccess] = useState<string | null>(null);

  // Backfill state
  const [backfilling, setBackfilling] = useState(false);
  const [plainTextFallbackIds, setPlainTextFallbackIds] = useState<Record<string, boolean>>({});

  // Scheduled reply editing state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState<string>("");
  const [editScheduleInput, setEditScheduleInput] = useState<string>("");
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      try {
        const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const effectiveTz = detected || initialDetail.userTimezone || "UTC";
        setBrowserTz(effectiveTz);
        setScheduleInput((prev) => prev || getDefaultScheduleInputValue(effectiveTz));
      } catch {
        setScheduleInput((prev) => prev || getDefaultScheduleInputValue("UTC"));
      }

      try {
        const savedDraft = window.sessionStorage.getItem(draftStorageKey);
        if (savedDraft) setBodyText(savedDraft);
      } catch {}
    });
    return () => {
      active = false;
    };
  }, [draftStorageKey, initialDetail.userTimezone]);

  useEffect(() => {
    try {
      if (bodyText) {
        window.sessionStorage.setItem(draftStorageKey, bodyText);
      } else {
        window.sessionStorage.removeItem(draftStorageKey);
      }
    } catch {}
  }, [bodyText, draftStorageKey]);

  const refreshThread = async (withBackfill = false) => {
    try {
      const url = withBackfill
        ? `/api/v1/replies/${detail.anchorMessageId}/backfill`
        : `/api/v1/replies/${detail.anchorMessageId}`;
      const res = await fetch(url, {
        method: withBackfill ? "POST" : "GET",
      });
      if (res.ok) {
        const json = await res.json();
        if (json?.data) {
          setDetail(json.data);
        }
      }
    } catch {}
  };

  // Automatically attempt IMAP backfill once if any message is currently preview-only
  useEffect(() => {
    const hasMissing = initialDetail.messages.some((m) => m.isPreviewOnly);
    if (!hasMissing) return;
    let cancelled = false;
    Promise.resolve()
      .then(() => {
        if (!cancelled) setBackfilling(true);
        return fetch(`/api/v1/replies/${initialDetail.anchorMessageId}/backfill`, {
          method: "POST",
        });
      })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!cancelled && json?.data) {
          setDetail(json.data);
        }
      })
      .catch(() => null)
      .finally(() => {
        if (!cancelled) setBackfilling(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initialDetail.anchorMessageId, initialDetail.messages]);

  const scheduledTargetIso = useMemo(() => {
    if (!scheduleInput) return null;
    const dt = DateTime.fromISO(scheduleInput, { zone: browserTz });
    return dt.isValid ? dt.toUTC().toISO() : null;
  }, [scheduleInput, browserTz]);

  const latestSubject = useMemo(() => {
    const last = detail.messages[detail.messages.length - 1];
    const base = (last?.subject || detail.subject || "").replace(/^(?:re:\s*)+/i, "").trim();
    return base ? `Re: ${base}` : "Re: (no subject)";
  }, [detail.messages, detail.subject]);

  const handleManualBackfill = async () => {
    setBackfilling(true);
    try {
      await refreshThread(true);
    } finally {
      setBackfilling(false);
    }
  };

  const handleSendOrSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setComposerError(null);
    setComposerSuccess(null);

    if (!bodyText.trim()) {
      setComposerError("Please enter a reply message.");
      return;
    }

    let scheduledForIso: string | undefined;
    if (mode === "schedule") {
      const parsedDt = DateTime.fromISO(scheduleInput, { zone: browserTz });
      if (!parsedDt.isValid) {
        setComposerError("Please select a valid date and time.");
        return;
      }
      if (isScheduledTimeInPast(parsedDt)) {
        setComposerError("Scheduled time must be in the future.");
        return;
      }
      scheduledForIso = parsedDt.toUTC().toISO() || undefined;
    }

    setSending(true);
    try {
      const res = await fetch(`/api/v1/replies/${detail.anchorMessageId}/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bodyText,
          subject: latestSubject,
          mode,
          scheduledFor: scheduledForIso,
          userTimezone: browserTz,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        // Keep draft intact on failure!
        setComposerError(json?.error || "Failed to process reply. Your draft was kept.");
        return;
      }

      setBodyText("");
      try {
        window.sessionStorage.removeItem(draftStorageKey);
      } catch {}
      setComposerSuccess(
        mode === "schedule"
          ? "Reply scheduled. It will be sent automatically at the scheduled time."
          : "Reply sent successfully."
      );
      await refreshThread(false);
    } catch {
      setComposerError("Network error while sending reply. Your draft was preserved.");
    } finally {
      setSending(false);
    }
  };

  const startEditingScheduled = (item: InboxScheduledReplyItem) => {
    setEditingId(item.id);
    setEditBody(item.bodyText);
    setEditScheduleInput(toLocalDateTimeInputValue(item.scheduledFor, browserTz));
    setEditError(null);
  };

  const handleSaveScheduledEdit = async (item: InboxScheduledReplyItem, resumeIfHeld = false) => {
    setEditError(null);
    if (!editBody.trim()) {
      setEditError("Reply body cannot be empty.");
      return;
    }
    const parsedDt = DateTime.fromISO(editScheduleInput, { zone: browserTz });
    if (!parsedDt.isValid) {
      setEditError("Please choose a valid future date and time.");
      return;
    }
    if (isScheduledTimeInPast(parsedDt)) {
      setEditError("Scheduled time must be in the future.");
      return;
    }

    setEditSaving(true);
    try {
      const res = await fetch(`/api/v1/replies/scheduled/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bodyText: editBody,
          scheduledFor: parsedDt.toUTC().toISO(),
          userTimezone: browserTz,
          resumeIfHeld,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setEditError(json?.error || "Failed to update scheduled reply.");
        return;
      }
      setEditingId(null);
      await refreshThread(false);
    } catch {
      setEditError("Network error updating scheduled reply.");
    } finally {
      setEditSaving(false);
    }
  };

  const handleCancelScheduled = async (scheduledId: string) => {
    setEditSaving(true);
    try {
      const res = await fetch(`/api/v1/replies/scheduled/${scheduledId}`, {
        method: "DELETE",
      });
      if (res.ok) {
        if (editingId === scheduledId) setEditingId(null);
        await refreshThread(false);
      }
    } finally {
      setEditSaving(false);
    }
  };

  const canSend = !detail.workspacePaused && Boolean(detail.mailbox?.connected);

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-16">
      {/* Top Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <Link href="/app/replies">
            <Button variant="secondary" size="sm" icon={<ArrowLeft size={14} />}>
              Back to Inbox
            </Button>
          </Link>
          <div className="min-w-0">
            <h1 className="text-lg font-semibold text-fg truncate">{detail.subject}</h1>
            <div className="flex items-center gap-2 mt-0.5 flex-wrap">
              <ReplyCategoryControls
                messageId={detail.anchorMessageId}
                initialCategory={detail.replyCategory}
                source={detail.replyCategorySource}
              />
            </div>
          </div>
        </div>

        <Button
          variant="secondary"
          size="sm"
          onClick={handleManualBackfill}
          disabled={backfilling}
          icon={<RefreshCw size={14} className={backfilling ? "animate-spin" : ""} />}
        >
          {backfilling ? "Syncing IMAP..." : "Sync Full Bodies"}
        </Button>
      </div>

      {/* Metadata Summary Card */}
      <Card className="glass p-4 grid gap-4 sm:grid-cols-3">
        {/* Lead Info */}
        <div className="space-y-1 min-w-0">
          <div className="text-[11px] uppercase tracking-wider text-muted font-medium flex items-center gap-1.5">
            <User size={12} /> Lead
          </div>
          <div className="text-sm font-medium text-fg truncate">
            {detail.lead.href ? (
              <Link href={detail.lead.href} className="hover:underline inline-flex items-center gap-1">
                <span>{detail.lead.name || detail.lead.email || "Unknown Lead"}</span>
                <ExternalLink size={12} className="text-muted shrink-0" />
              </Link>
            ) : (
              <span>{detail.lead.name || detail.lead.email || "Unknown Lead"}</span>
            )}
          </div>
          {detail.lead.email && (
            <div className="text-xs font-mono text-muted truncate">
              {detail.lead.href ? (
                <Link href={detail.lead.href} className="hover:text-fg hover:underline">
                  {detail.lead.email}
                </Link>
              ) : (
                detail.lead.email
              )}
            </div>
          )}
          {detail.lead.company && (
            <div className="text-xs text-muted flex items-center gap-1 truncate">
              <Building2 size={12} className="shrink-0" />
              {detail.lead.href ? (
                <Link href={detail.lead.href} className="hover:text-fg hover:underline truncate">
                  {detail.lead.company}
                </Link>
              ) : (
                <span className="truncate">{detail.lead.company}</span>
              )}
            </div>
          )}
          {detail.lead.timezone && (
            <LeadLocalTimeBadge
              timezone={detail.lead.timezone}
              className="text-[11px] text-muted block pt-0.5"
            />
          )}
        </div>

        {/* Campaign & Sequence Step */}
        <div className="space-y-1 min-w-0">
          <div className="text-[11px] uppercase tracking-wider text-muted font-medium">
            Campaign & Step
          </div>
          {detail.campaign ? (
            <>
              <div className="text-sm font-medium text-fg truncate">
                <Link
                  href={detail.campaign.href}
                  className="hover:underline inline-flex items-center gap-1"
                >
                  <span className="truncate">{detail.campaign.name}</span>
                  <ExternalLink size={12} className="text-muted shrink-0" />
                </Link>
              </div>
              {detail.campaign.sequenceStepLabel && (
                <Badge variant="neutral" size="sm">
                  {detail.campaign.sequenceStepLabel}
                </Badge>
              )}
            </>
          ) : (
            <div className="space-y-1">
              <Badge variant="warning" size="sm">
                No campaign matched
              </Badge>
              <p className="text-[11px] text-muted">
                This reply could not be matched to a single campaign unambiguously.
              </p>
            </div>
          )}
        </div>

        {/* Mailbox Used */}
        <div className="space-y-1 min-w-0">
          <div className="text-[11px] uppercase tracking-wider text-muted font-medium flex items-center gap-1.5">
            <Mail size={12} /> Mailbox Used
          </div>
          {detail.mailbox ? (
            <>
              <div className="text-sm font-medium text-fg truncate">{detail.mailbox.label}</div>
              <div className="text-xs font-mono text-muted truncate">
                {detail.mailbox.fromEmail}
              </div>
              <Badge variant={detail.mailbox.connected ? "success" : "danger"} size="sm" dot>
                {detail.mailbox.connected ? "Connected" : "Disconnected"}
              </Badge>
            </>
          ) : (
            <Badge variant="danger" size="sm">
              No mailbox found
            </Badge>
          )}
        </div>
      </Card>

      {/* Workspace Pause or Disconnected Mailbox Alerts */}
      {detail.workspacePaused && (
        <div
          role="alert"
          className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2.5"
        >
          <ShieldAlert size={16} className="shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">Workspace sending is paused</div>
            <p className="mt-0.5">
              {detail.workspacePauseReason ||
                "Sending (including immediate and scheduled replies) is paused for this workspace."}
            </p>
          </div>
        </div>
      )}

      {detail.mailbox && !detail.mailbox.connected && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2.5"
        >
          <AlertTriangle size={16} className="shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold">Original sending mailbox is disconnected</div>
            <p className="mt-0.5">
              {detail.mailbox.disconnectReason ||
                "Reconnect this mailbox under Email Accounts before sending replies."}
            </p>
          </div>
        </div>
      )}

      {/* Thread Messages (Chronological) */}
      <div className="space-y-3">
        {detail.messages.map((msg) => {
          const isInbound = msg.direction === "in";
          const showPlain = Boolean(plainTextFallbackIds[msg.id]) || !msg.bodyHtml;
          return (
            <Card
              key={msg.id}
              className={`p-5 space-y-3 ${
                isInbound
                  ? "border-border"
                  : "border-emerald-500/30 bg-emerald-500/[0.03]"
              }`}
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-border pb-2.5">
                <div className="flex items-center gap-2 flex-wrap min-w-0">
                  <Badge variant={isInbound ? "neutral" : "success"} size="sm">
                    {isInbound ? "Lead" : "You"}
                  </Badge>
                  <span className="text-xs font-medium text-fg truncate">
                    {msg.fromEmail || (isInbound ? detail.lead.email : msg.mailboxEmail) || "Unknown"}
                  </span>
                  {msg.kind === "initial" && (
                    <Badge variant="neutral" size="sm">
                      Initial
                    </Badge>
                  )}
                  {msg.kind === "followup" && (
                    <Badge variant="neutral" size="sm">
                      Step {msg.stepNo}
                    </Badge>
                  )}
                  {msg.kind === "auto_reply" && (
                    <Badge variant="accent" size="sm">
                      Auto-Reply
                    </Badge>
                  )}
                  {msg.isPreviewOnly && (
                    <Badge variant="warning" size="sm">
                      Preview only
                    </Badge>
                  )}
                  {msg.status === "sending" && (
                    <Badge variant="warning" size="sm">
                      Sending...
                    </Badge>
                  )}
                  {msg.status === "failed" && (
                    <Badge variant="danger" size="sm">
                      Failed
                    </Badge>
                  )}
                </div>

                <div className="flex items-center gap-3 text-xs text-muted shrink-0">
                  {msg.bodyHtml && msg.bodyText && (
                    <button
                      type="button"
                      onClick={() =>
                        setPlainTextFallbackIds((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                      }
                      className="text-xs text-muted hover:text-fg underline"
                    >
                      {showPlain ? "Show HTML" : "Plain text"}
                    </button>
                  )}
                  <LocalDateTime value={msg.sentAt} includeTimezone />
                </div>
              </div>

              <div className="text-xs text-muted">
                Subject: <span className="text-fg font-medium">{msg.subject}</span>
                {msg.mailboxEmail && (
                  <span className="ml-3">
                    Mailbox: <span className="font-mono">{msg.mailboxEmail}</span>
                  </span>
                )}
              </div>

              {!showPlain && msg.bodyHtml ? (
                <div className="space-y-1.5">
                  <SandboxedEmailFrame html={msg.bodyHtml} title={msg.subject} />
                  <p className="text-[11px] text-muted">
                    Remote images and scripts are blocked by default for privacy and security.
                  </p>
                </div>
              ) : (
                <div className="text-sm text-fg whitespace-pre-wrap leading-relaxed break-words">
                  {msg.bodyText || msg.snippet || "No message body available."}
                </div>
              )}
            </Card>
          );
        })}
      </div>

      {/* Scheduled / Held / Failed Replies in Thread */}
      {detail.scheduledReplies.length > 0 && (
        <div className="space-y-3">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted flex items-center gap-1.5">
            <Clock size={13} /> Scheduled & Pending Replies
          </h2>
          {detail.scheduledReplies.map((sr) => {
            const isEditing = editingId === sr.id;
            const editable = sr.status === "scheduled" || sr.status === "held" || sr.status === "failed";
            return (
              <Card key={sr.id} className="glass p-4 space-y-3 border-borderStrong">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge variant={getScheduledBadgeVariant(sr.status)} size="sm" dot>
                      {sr.status}
                    </Badge>
                    <span className="text-xs font-medium text-fg">{sr.subject}</span>
                  </div>
                  <div className="flex items-center gap-3 text-xs text-muted flex-wrap">
                    <span className="inline-flex items-center gap-1">
                      <Calendar size={12} />
                      <LocalDateTime value={sr.scheduledFor} includeTimezone />
                    </span>
                    {detail.lead.timezone && (
                      <LeadLocalTimeBadge
                        timezone={detail.lead.timezone}
                        atDate={sr.scheduledFor}
                        labelPrefix="Lead"
                      />
                    )}
                  </div>
                </div>

                {sr.holdReason && (
                  <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
                    {sr.holdReason}
                  </div>
                )}

                {sr.error && (
                  <div className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                    {sr.error}
                  </div>
                )}

                {isEditing ? (
                  <div className="space-y-3 pt-1">
                    <textarea
                      value={editBody}
                      onChange={(e) => setEditBody(e.target.value)}
                      rows={5}
                      className="input h-auto py-2 w-full text-sm"
                    />
                    <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                      <div className="flex items-center gap-2">
                        <label className="text-xs text-muted whitespace-nowrap">
                          Send at ({browserTz}):
                        </label>
                        <input
                          type="datetime-local"
                          value={editScheduleInput}
                          onChange={(e) => setEditScheduleInput(e.target.value)}
                          className="input h-8 text-xs w-auto"
                        />
                      </div>
                      {detail.lead.timezone && editScheduleInput && (
                        <LeadLocalTimeBadge
                          timezone={detail.lead.timezone}
                          atDate={
                            DateTime.fromISO(editScheduleInput, { zone: browserTz }).toUTC().toISO() ||
                            undefined
                          }
                          labelPrefix="Lead local"
                          className="text-xs text-muted"
                        />
                      )}
                    </div>
                    {editError && <p className="text-xs text-danger">{editError}</p>}
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        disabled={editSaving}
                        onClick={() =>
                          handleSaveScheduledEdit(sr, sr.status === "held" || sr.status === "failed")
                        }
                      >
                        {sr.status === "held" || sr.status === "failed"
                          ? "Save & Reschedule"
                          : "Save Changes"}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={editSaving}
                        onClick={() => setEditingId(null)}
                        icon={<X size={13} />}
                      >
                        Close
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="text-sm text-fg whitespace-pre-wrap leading-relaxed bg-bgSubtle rounded-md p-3 border border-border">
                      {sr.bodyText}
                    </div>
                    {editable && (
                      <div className="flex items-center gap-2 flex-wrap">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          disabled={editSaving}
                          onClick={() => startEditingScheduled(sr)}
                          icon={<Edit3 size={13} />}
                        >
                          {sr.status === "held" || sr.status === "failed"
                            ? "Edit & Reschedule"
                            : "Edit / Reschedule"}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={editSaving}
                          onClick={() => handleCancelScheduled(sr.id)}
                          icon={<Trash2 size={13} />}
                        >
                          Cancel Reply
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </Card>
            );
          })}
        </div>
      )}

      {/* Reply Composer */}
      <Card className="glass p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-border pb-3">
          <div className="space-y-0.5 text-xs">
            <div className="font-semibold text-fg">
              Reply from{" "}
              <span className="font-mono">{detail.mailbox?.fromEmail || "Original mailbox"}</span> to{" "}
              <span className="font-mono">{detail.lead.email || "Lead"}</span>
            </div>
            <div className="text-muted">Subject: {latestSubject}</div>
          </div>

          <div className="inline-flex rounded-md border border-border bg-bgSubtle p-0.5">
            <button
              type="button"
              onClick={() => setMode("now")}
              className={`px-3 py-1 rounded text-xs font-medium transition-colors ${
                mode === "now" ? "bg-surface text-fg shadow-xs" : "text-muted hover:text-fg"
              }`}
            >
              Send now
            </button>
            <button
              type="button"
              onClick={() => setMode("schedule")}
              className={`px-3 py-1 rounded text-xs font-medium transition-colors ${
                mode === "schedule" ? "bg-surface text-fg shadow-xs" : "text-muted hover:text-fg"
              }`}
            >
              Schedule
            </button>
          </div>
        </div>

        <form onSubmit={handleSendOrSchedule} className="space-y-3">
          <textarea
            aria-label="Reply message body"
            value={bodyText}
            onChange={(e) => setBodyText(e.target.value)}
            rows={6}
            placeholder="Write your reply... Sent exactly as typed with no tracking pixel, link rewriting, or auto-footer."
            className="input h-auto py-2.5 w-full text-sm resize-y"
          />

          {mode === "schedule" && (
            <div className="rounded-lg border border-border bg-bgSubtle p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="schedule-datetime" className="text-xs font-medium text-fg">
                  Send at ({browserTz}):
                </label>
                <input
                  id="schedule-datetime"
                  type="datetime-local"
                  value={scheduleInput}
                  onChange={(e) => setScheduleInput(e.target.value)}
                  className="input h-8 text-xs w-auto"
                />
              </div>

              <div className="text-xs text-muted space-y-0.5">
                {detail.lead.timezone && scheduledTargetIso ? (
                  <LeadLocalTimeBadge
                    timezone={detail.lead.timezone}
                    atDate={scheduledTargetIso}
                    labelPrefix="Lead's local time"
                    className="block font-medium text-fg"
                  />
                ) : (
                  <span>Lead timezone unavailable</span>
                )}
              </div>
            </div>
          )}

          {composerError && (
            <div
              role="alert"
              className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300"
            >
              {composerError}
            </div>
          )}

          {composerSuccess && (
            <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
              {composerSuccess}
            </div>
          )}

          <div className="flex items-center justify-between gap-3">
            <span className="text-[11px] text-muted">
              Plain text only — no footer, pixel, or link rewriting.
            </span>
            <Button
              type="submit"
              variant="primary"
              size="md"
              disabled={sending || !canSend}
              icon={mode === "schedule" ? <Clock size={15} /> : <Send size={15} />}
            >
              {sending
                ? mode === "schedule"
                  ? "Scheduling..."
                  : "Sending..."
                : mode === "schedule"
                ? "Schedule Reply"
                : "Send Reply"}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
