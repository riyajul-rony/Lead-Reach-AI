import Link from "next/link";
import { ShieldCheck, Inbox } from "lucide-react";
import { requireUser } from "@/server/auth/guards";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Pagination } from "@/components/pagination";
import { parsePageParam } from "@/lib/query-params";
import { VALID_REPLY_CATEGORIES } from "@/server/ai/reply-classifier";
import { listInboxReplies } from "@/server/email/inbox-reply-service";
import { InboxFilterBar } from "@/components/outreach/inbox-filter-bar";
import { ReplyCard } from "@/components/outreach/reply-card";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Inbox — Lead Reach AI",
  description: "Read lead conversations, inspect threads, and send or schedule clean replies.",
};

export default async function RepliesInboxPage({
  searchParams,
}: {
  searchParams?: Promise<{ page?: string; category?: string; campaignId?: string }>;
}) {
  const user = await requireUser();
  const userId = user.id;

  const sp = searchParams ? await searchParams : {};
  const currentPage = parsePageParam(sp.page);
  const selectedCategory =
    sp.category && (VALID_REPLY_CATEGORIES as readonly string[]).includes(sp.category)
      ? sp.category
      : "all";
  const selectedCampaignId = sp.campaignId?.trim() || "all";
  const pageSize = 50;

  let loadError: string | null = null;
  let data: Awaited<ReturnType<typeof listInboxReplies>> | null = null;

  try {
    data = await listInboxReplies({
      userId,
      page: currentPage,
      pageSize,
      category: selectedCategory,
      campaignId: selectedCampaignId,
    });
  } catch (err: unknown) {
    loadError = err instanceof Error ? err.message : "Failed to load inbox replies.";
  }

  const replies = data?.items || [];
  const totalRepliesCount = data?.totalCount || 0;

  return (
    <div className="mx-auto max-w-5xl space-y-5 pb-16">
      <PageHeader
        title="Inbox"
        description="Lead replies from your connected mailboxes. Click any message to open the full thread."
        actions={
          <div className="flex items-center gap-2">
            <span className="hidden sm:inline-flex items-center gap-1.5 text-xs text-[var(--badge-success-text)] font-medium px-2.5 py-1 rounded-md bg-[var(--badge-success-bg)] border border-[var(--badge-success-border)]">
              <ShieldCheck size={13} /> Stop-On-Reply
            </span>
            <Link href="/app/outreach">
              <Button variant="secondary" size="sm">
                Campaigns
              </Button>
            </Link>
          </div>
        }
      />

      <InboxFilterBar
        categories={["all", ...VALID_REPLY_CATEGORIES]}
        selectedCategory={selectedCategory}
        selectedCampaignId={selectedCampaignId}
        campaigns={data?.campaigns || []}
        heldNotifications={data?.heldNotifications || []}
      />

      {loadError ? (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-700 dark:text-rose-300"
        >
          {loadError}
        </div>
      ) : replies.length === 0 ? (
        <Card className="p-8">
          <EmptyState
            icon={<Inbox size={20} />}
            title="Your inbox is clear"
            description={
              selectedCategory !== "all" || selectedCampaignId !== "all"
                ? "No conversations match the selected category or campaign filter."
                : "When leads reply to your outreach emails, their conversations will appear here automatically."
            }
            actionLabel={
              selectedCategory !== "all" || selectedCampaignId !== "all"
                ? "Clear Filters"
                : "Launch an Outreach Campaign"
            }
            actionHref={
              selectedCategory !== "all" || selectedCampaignId !== "all"
                ? "/app/replies"
                : "/app/outreach/new"
            }
          />
        </Card>
      ) : (
        <div className="space-y-3">
          <div className="text-xs text-muted flex items-center justify-between px-1">
            <span>
              Showing {replies.length} of {totalRepliesCount} conversations
            </span>
          </div>

          <Card className="divide-y divide-border overflow-hidden">
            {replies.map((reply) => (
              <ReplyCard key={reply.id} reply={reply} />
            ))}
          </Card>

          <Pagination
            currentPage={currentPage}
            totalCount={totalRepliesCount}
            pageSize={pageSize}
            basePath="/app/replies"
            searchParams={sp}
          />
        </div>
      )}
    </div>
  );
}
