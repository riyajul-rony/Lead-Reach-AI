"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { DateTime } from "luxon";
import {
  ArrowLeft,
  AlertTriangle,
  Building2,
  Calendar,
  ChevronDown,
  ChevronUp,
  Clock,
  Edit3,
  ExternalLink,
  Mail,
  Megaphone,
  RefreshCw,
  Reply,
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
  InboxThreadMessage,
} from "@/server/email/inbox-reply-service";

function toLocalDateTimeInputValue(isoString: string, zone: string): string {
  const dt = DateTime.fromISO(isoString, { zone: "utc" }).setZone(zone);
  if (!dt.isValid) return "";
  return dt.toFormat("yyyy-MM-dd'T'HH:mm");
}

function getDefaultScheduleInputValue(zone: string): string {
  return DateTime.now()
    .setZone(zone)
    .plus({ hours: 1 })
    .startOf("minute")
    .toFormat("yyyy-MM-dd'T'HH:mm");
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

function getMessageSenderInitial(msg: InboxThreadMessage, detail: InboxThreadDetail): string {
  if (msg.direction === "out") {
    const src = detail.mailbox?.fromName || msg.mailboxEmail || "Y";
    return src.trim().charAt(0).toUpperCase() || "Y";
  }
  const src = detail.lead.name || msg.fromEmail || detail.lead.email || "L";
  return src.trim().charAt(0).toUpperCase() || "L";
}

function getMessagePreviewLine(msg: InboxThreadMessage): string {
  const raw = (msg.snippet || msg.bodyText || "").replace(/\s+/g, " ").trim();
  return raw ? raw.slice(0, 110) : "No message preview";
}

export function ReplyConversationClient({
  initialDetail,
}: {
  initialDetail: InboxThreadDetail;
}) {
  const [detail, setDetail] = useState<InboxThreadDetail>(initialDetail);
  const [browserTz, setBrowserTz] = useState<string>(initialDetail.userTimezone || "UTC");

  // Gmail-style collapsible messages: latest message expanded by default; older messages toggleable
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>(() => {
    const map: Record<string, boolean> = {};
    const msgs = initialDetail.messages;
    if (msgs.length <= 2) {
      for (const m of msgs) map[m.id] = true;
    } else {
      const lastMsg = msgs[msgs.length - 1];
      if (lastMsg) map[lastMsg.id] = true;
    }
    return map;
  });

  // Composer state (draft preserved on failure)
  const draftStorageKey = `leadreach:reply-draft:${initialDetail.anchorMessageId}`;
  const [bodyText, setBodyText] = useState<string>("");
  const [mode, setMode] = useState<"now" | "schedule">("now");
  const [scheduleInput, setScheduleInput] = useState<string>("");
  const [sending, setSending] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [composerSuccess, setComposerSuccess] = useState<string | null>(null);

  // Backfill & plain text toggle state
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
          const nextDetail = json.data as InboxThreadDetail;
          setDetail(nextDetail);
          const newest = nextDetail.messages[nextDetail.messages.length - 1];
          if (newest) {
            setExpandedIds((prev) => ({ ...prev, [newest.id]: true }));
          }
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

  const toggleExpandMessage = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const expandAllMessages = () => {
    const all: Record<string, boolean> = {};
    for (const m of detail.messages) all[m.id] = true;
    setExpandedIds(all);
  };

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
          : "Reply sent."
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
  const hasCollapsedMessages = detail.messages.some((m) => !expandedIds[m.id]);

  return (
    <div className="mx-auto max-w-4xl space-y-4 pb-16">
      {/* Gmail-style Top Action Bar */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Link href="/app/replies">
            <Button variant="ghost" size="sm" icon={<ArrowLeft size={15} />}>
              Inbox
            </Button>
          </Link>
          <span className="text-xs text-muted">
            {detail.messages.length} {detail.messages.length === 1 ? "message" : "messages"}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {hasCollapsedMessages && (
            <Button variant="ghost" size="sm" onClick={expandAllMessages}>
              Expand all
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            onClick={handleManualBackfill}
            disabled={backfilling}
            icon={<RefreshCw size={13} className={backfilling ? "animate-spin" : ""} />}
          >
            {backfilling ? "Syncing..." : "Sync IMAP"}
          </Button>
        </div>
      </div>

      {/* Gmail-style Subject + Compact Context Strip */}
      <div className="space-y-3 px-1">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h1 className="text-xl font-semibold tracking-tight text-fg">{detail.subject}</h1>
          <ReplyCategoryControls
            messageId={detail.anchorMessageId}
            initialCategory={detail.replyCategory}
            source={detail.replyCategorySource}
          />
        </div>

        {/* Single clean metadata pill strip */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {/* Lead */}
          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-surface border border-border">
            <User size={12} className="text-muted shrink-0" />
            {detail.lead.href ? (
              <Link href={detail.lead.href} className="font-medium text-fg hover:underline inline-flex items-center gap-1">
                <span>{detail.lead.name || detail.lead.email || "Unknown lead"}</span>
                {detail.lead.name && detail.lead.email && (
                  <span className="text-muted font-mono">&lt;{detail.lead.email}&gt;</span>
                )}
                <ExternalLink size={11} className="text-muted" />
              </Link>
            ) : (
              <span className="font-medium text-fg">
                {detail.lead.name || detail.lead.email || "Unknown lead"}
              </span>
            )}
            {detail.lead.company && (
              <span className="text-muted inline-flex items-center gap-1">
                · <Building2 size={11} /> {detail.lead.company}
              </span>
            )}
            {detail.lead.timezone && (
              <LeadLocalTimeBadge
                timezone={detail.lead.timezone}
                className="text-muted pl-1 border-l border-border"
              />
            )}
          </div>

          {/* Campaign & Step */}
          {detail.campaign ? (
            <Link
              href={detail.campaign.href}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-surface border border-border hover:border-borderStrong transition-colors"
            >
              <Megaphone size={12} className="text-muted shrink-0" />
              <span className="font-medium text-fg">{detail.campaign.name}</span>
              {detail.campaign.sequenceStepLabel && (
                <span className="text-muted">· {detail.campaign.sequenceStepLabel}</span>
              )}
              <ExternalLink size={11} className="text-muted" />
            </Link>
          ) : (
            <Badge variant="warning" size="sm">
              No campaign matched
            </Badge>
          )}

          {/* Original Mailbox */}
          {detail.mailbox ? (
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-surface border border-border">
              <Mail size={12} className="text-muted shrink-0" />
              <span className="font-mono text-fg">{detail.mailbox.fromEmail}</span>
              <span
                className={`h-2 w-2 rounded-full ${
                  detail.mailbox.connected ? "bg-emerald-500" : "bg-rose-500"
                }`}
                title={detail.mailbox.connected ? "Connected" : "Disconnected"}
              />
            </div>
          ) : (
            <Badge variant="danger" size="sm">
              No mailbox found
            </Badge>
          )}
        </div>
      </div>

      {/* Workspace Pause or Disconnected Mailbox Alerts */}
      {detail.workspacePaused && (
        <div
          role="alert"
          className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2.5"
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
          className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3.5 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2.5"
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

      {/* Gmail-style Message Stack */}
      <Card className="divide-y divide-border overflow-hidden">
        {detail.messages.map((msg) => {
          const isInbound = msg.direction === "in";
          const isExpanded = Boolean(expandedIds[msg.id]);
          const showPlain = Boolean(plainTextFallbackIds[msg.id]) || !msg.bodyHtml;
          const initial = getMessageSenderInitial(msg, detail);
          const senderTitle = isInbound
            ? detail.lead.name || msg.fromEmail || detail.lead.email || "Lead"
            : detail.mailbox?.fromName || "You";
          const senderEmail = msg.fromEmail || (isInbound ? detail.lead.email : msg.mailboxEmail);
          const recipientLabel = isInbound
            ? msg.toEmail || detail.mailbox?.fromEmail || "me"
            : msg.toEmail || detail.lead.email || "lead";

          return (
            <div
              key={msg.id}
              className={isInbound ? "bg-surface" : "bg-bgSubtle/50"}
            >
              {/* Clickable Gmail-style Message Header */}
              <div
                role="button"
                tabIndex={0}
                aria-expanded={isExpanded}
                onClick={(e) => {
                  const target = e.target as HTMLElement | null;
                  if (target?.closest("button[data-stop-toggle='true'], a")) return;
                  toggleExpandMessage(msg.id);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    toggleExpandMessage(msg.id);
                  }
                }}
                className="px-5 py-3.5 flex items-center justify-between gap-3 cursor-pointer hover:bg-surface-hover/60 transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <div
                    aria-hidden="true"
                    className={`h-8 w-8 shrink-0 rounded-full flex items-center justify-center text-xs font-semibold border ${
                      isInbound
                        ? "bg-bgSubtle border-border text-fg"
                        : "bg-[var(--badge-success-bg)] border-[var(--badge-success-border)] text-[var(--badge-success-text)]"
                    }`}
                  >
                    {initial}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-fg truncate">
                        {senderTitle}
                      </span>
                      {senderEmail && (
                        <span className="text-xs font-mono text-muted truncate">
                          &lt;{senderEmail}&gt;
                        </span>
                      )}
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

                    {isExpanded ? (
                      <div className="text-xs text-muted truncate">
                        to {recipientLabel}
                      </div>
                    ) : (
                      <div className="text-xs text-muted truncate">
                        {getMessagePreviewLine(msg)}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2.5 shrink-0 text-xs text-muted">
                  {isExpanded && msg.bodyHtml && msg.bodyText && (
                    <button
                      type="button"
                      data-stop-toggle="true"
                      onClick={() =>
                        setPlainTextFallbackIds((prev) => ({
                          ...prev,
                          [msg.id]: !prev[msg.id],
                        }))
                      }
                      className="text-xs text-muted hover:text-fg underline"
                    >
                      {showPlain ? "HTML view" : "Plain text"}
                    </button>
                  )}
                  <LocalDateTime value={msg.sentAt} />
                  {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </div>
              </div>

              {/* Expanded Email Body */}
              {isExpanded && (
                <div className="px-5 pb-5 pl-16 space-y-2">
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
                </div>
              )}
            </div>
          );
        })}
      </Card>

      {/* Scheduled / Held / Failed Replies in Thread */}
      {detail.scheduledReplies.length > 0 && (
        <div className="space-y-2.5">
          <div className="text-xs font-semibold uppercase tracking-wider text-muted flex items-center gap-1.5 px-1">
            <Clock size={13} /> Scheduled &amp; Pending Replies
          </div>
          {detail.scheduledReplies.map((sr) => {
            const isEditing = editingId === sr.id;
            const editable =
              sr.status === "scheduled" || sr.status === "held" || sr.status === "failed";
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
                            DateTime.fromISO(editScheduleInput, { zone: browserTz })
                              .toUTC()
                              .toISO() || undefined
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

      {/* Gmail-style Inline Reply Composer */}
      <Card className="glass p-5 space-y-3.5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs text-muted min-w-0">
            <Reply size={14} className="text-fg shrink-0" />
            <span className="font-medium text-fg truncate">
              {detail.lead.email || "Lead"}
            </span>
            <span className="truncate">
              via <span className="font-mono">{detail.mailbox?.fromEmail || "mailbox"}</span>
            </span>
          </div>

          <div className="inline-flex rounded-md border border-border bg-bgSubtle p-0.5 shrink-0">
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
            rows={5}
            placeholder="Write your reply..."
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

              <div className="text-xs text-muted">
                {detail.lead.timezone && scheduledTargetIso ? (
                  <LeadLocalTimeBadge
                    timezone={detail.lead.timezone}
                    atDate={scheduledTargetIso}
                    labelPrefix="Lead's local time"
                    className="font-medium text-fg"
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
              {latestSubject} · Plain text only (no footer, pixel, or link rewriting)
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
                ? "Schedule Send"
                : "Send"}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
