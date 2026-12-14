"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Building2, Calendar, Megaphone } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ReplyCategoryControls } from "@/components/outreach/reply-category-controls";
import { LocalDateTime } from "@/components/outreach/local-date-time";
import type { InboxReplyListItem } from "@/server/email/inbox-reply-service";

export function ReplyCard({ reply }: { reply: InboxReplyListItem }) {
  const router = useRouter();
  const threadHref = `/app/replies/${reply.id}`;

  const handleCardClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest("a, button, select, input, textarea")) {
      return;
    }
    router.push(threadHref);
  };

  return (
    <div
      onClick={handleCardClick}
      className="p-5 hover:bg-surface-hover transition-colors duration-150 flex flex-col sm:flex-row items-start justify-between gap-4 cursor-pointer"
    >
      <div className="space-y-2 flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <Link
            href={threadHref}
            className="font-semibold text-sm text-fg hover:underline truncate"
          >
            {reply.subject}
          </Link>
          <Badge variant="success" size="sm" dot>
            Replied
          </Badge>
          {reply.isPreviewOnly && (
            <Badge variant="warning" size="sm">
              Preview only
            </Badge>
          )}
          <ReplyCategoryControls
            messageId={reply.id}
            initialCategory={reply.replyCategory}
            source={reply.replyCategorySource}
          />
        </div>

        {/* Lead details (clickable) */}
        {(reply.lead.name || reply.lead.email || reply.lead.company) && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
            {reply.lead.href ? (
              <Link
                href={reply.lead.href}
                className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 hover:underline"
              >
                {reply.lead.name && (
                  <span className="font-medium text-fg">{reply.lead.name}</span>
                )}
                {reply.lead.email && (
                  <span className="text-text-muted font-mono text-[11px]">
                    {reply.lead.name ? `<${reply.lead.email}>` : reply.lead.email}
                  </span>
                )}
                {reply.lead.company && (
                  <span className="text-text-subtle inline-flex items-center gap-1">
                    • <Building2 size={11} /> {reply.lead.company}
                  </span>
                )}
              </Link>
            ) : (
              <>
                {reply.lead.name && (
                  <span className="font-medium text-fg">{reply.lead.name}</span>
                )}
                {reply.lead.email && (
                  <span className="text-text-muted font-mono text-[11px]">
                    {reply.lead.name ? `<${reply.lead.email}>` : reply.lead.email}
                  </span>
                )}
                {reply.lead.company && (
                  <span className="text-text-subtle">• {reply.lead.company}</span>
                )}
              </>
            )}
          </div>
        )}

        {/* Quoted-text-stripped preview */}
        <p className="text-xs text-muted line-clamp-2 leading-relaxed">
          {reply.preview || "No message body preview"}
        </p>

        {/* Campaign attribution + client-formatted timestamp */}
        <div className="flex flex-wrap items-center gap-3 text-xs text-muted pt-0.5">
          {reply.campaign ? (
            <Link
              href={reply.campaign.href}
              className="inline-flex items-center gap-1 text-fg hover:underline font-medium"
            >
              <Megaphone size={12} className="text-muted" />
              <span>{reply.campaign.name}</span>
            </Link>
          ) : (
            <Badge variant="warning" size="sm">
              No campaign matched
            </Badge>
          )}

          <span className="flex items-center gap-1">
            <Calendar size={12} />
            <LocalDateTime value={reply.sentAt} includeTimezone />
          </span>

          {reply.inReplyTo && (
            <span className="font-mono text-xs text-muted truncate max-w-[200px]">
              Ref: {reply.inReplyTo}
            </span>
          )}
        </div>
      </div>

      <Link href={threadHref} className="self-end sm:self-center shrink-0">
        <Button variant="ghost" size="sm">
          Open Thread <ArrowRight size={14} className="ml-1" />
        </Button>
      </Link>
    </div>
  );
}
