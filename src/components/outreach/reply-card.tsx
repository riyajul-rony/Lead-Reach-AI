"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Building2, ChevronRight, Megaphone } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ReplyCategoryControls } from "@/components/outreach/reply-category-controls";
import { LocalDateTime } from "@/components/outreach/local-date-time";
import type { InboxReplyListItem } from "@/server/email/inbox-reply-service";

function getSenderInitial(reply: InboxReplyListItem): string {
  const source = reply.lead.name || reply.lead.company || reply.lead.email || reply.fromEmail || "?";
  return source.trim().charAt(0).toUpperCase() || "?";
}

export function ReplyCard({ reply }: { reply: InboxReplyListItem }) {
  const router = useRouter();
  const threadHref = `/app/replies/${reply.id}`;
  const displayName = reply.lead.name || reply.lead.email || reply.fromEmail || "Unknown lead";
  const initial = getSenderInitial(reply);

  const handleRowClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest("a, button, select, input, textarea")) {
      return;
    }
    router.push(threadHref);
  };

  return (
    <div
      onClick={handleRowClick}
      className="group px-4 py-3.5 hover:bg-surface-hover transition-colors duration-150 flex items-start gap-3.5 cursor-pointer"
    >
      {/* Gmail-style Avatar Initial */}
      <div
        aria-hidden="true"
        className="mt-0.5 h-9 w-9 shrink-0 rounded-full bg-bgSubtle border border-border flex items-center justify-center text-xs font-semibold text-fg"
      >
        {initial}
      </div>

      {/* Main Content */}
      <div className="flex-1 min-w-0 space-y-1">
        {/* Top Row: Lead Identity + Timestamp */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            {reply.lead.href ? (
              <Link
                href={reply.lead.href}
                className="text-sm font-semibold text-fg hover:underline truncate"
              >
                {displayName}
              </Link>
            ) : (
              <span className="text-sm font-semibold text-fg truncate">{displayName}</span>
            )}

            {reply.lead.email && reply.lead.name && (
              <Link
                href={reply.lead.href || threadHref}
                className="text-xs font-mono text-muted hover:text-fg hover:underline truncate max-w-[220px]"
              >
                &lt;{reply.lead.email}&gt;
              </Link>
            )}

            {reply.lead.company && (
              <span className="inline-flex items-center gap-1 text-xs text-text-subtle truncate">
                <Building2 size={11} className="shrink-0" />
                {reply.lead.href ? (
                  <Link href={reply.lead.href} className="hover:text-fg hover:underline truncate">
                    {reply.lead.company}
                  </Link>
                ) : (
                  <span className="truncate">{reply.lead.company}</span>
                )}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <LocalDateTime
              value={reply.sentAt}
              className="text-xs text-muted whitespace-nowrap"
            />
            <Link
              href={threadHref}
              aria-label={`Open conversation: ${reply.subject}`}
              className="text-muted group-hover:text-fg transition-colors"
            >
              <ChevronRight size={15} />
            </Link>
          </div>
        </div>

        {/* Middle Row: Gmail-style Subject + Clean Snippet on one readable line */}
        <Link href={threadHref} className="block text-sm truncate">
          <span className="font-medium text-fg group-hover:underline">{reply.subject}</span>
          <span className="text-muted font-normal">
            {" "}
            — {reply.preview || "No message body preview"}
          </span>
        </Link>

        {/* Bottom Metadata Row: Campaign link (or explicit unmatched), Category, Preview-only */}
        <div className="flex items-center gap-2.5 flex-wrap pt-0.5">
          {reply.campaign ? (
            <Link
              href={reply.campaign.href}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-bgSubtle border border-border text-[11px] font-medium text-fg hover:border-borderStrong transition-colors"
            >
              <Megaphone size={11} className="text-muted shrink-0" />
              <span className="truncate max-w-[200px]">{reply.campaign.name}</span>
            </Link>
          ) : (
            <Badge variant="warning" size="sm">
              No campaign matched
            </Badge>
          )}

          <ReplyCategoryControls
            messageId={reply.id}
            initialCategory={reply.replyCategory}
            source={reply.replyCategorySource}
          />

          {reply.isPreviewOnly && (
            <Badge variant="neutral" size="sm">
              Preview only
            </Badge>
          )}
        </div>
      </div>
    </div>
  );
}
