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
  title: "Replies Inbox — Lead Reach AI",
  description: "Track responses from cold outreach leads, inspect threads, and schedule replies.",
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
  } catch (err: any) {
    loadError = err?.message || "Failed to load inbox replies.";
  }

  const replies = data?.items || [];
  const totalRepliesCount = data?.totalCount || 0;

  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-16">
      <PageHeader
        title="Replies & Inbound Leads"
        description="Incoming responses detected via IMAP. Open any conversation to inspect the thread or send/schedule a reply."
        actions={
          <Link href="/app/outreach">
            <Button variant="secondary" size="sm">
              View Campaigns
            </Button>
          </Link>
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
            title="No Replies Found"
            description={
              selectedCategory !== "all" || selectedCampaignId !== "all"
                ? "No replies match the selected campaign or category filters."
                : "When prospective leads reply to your cold emails, our background IMAP poller captures them automatically and surfaces them here."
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
        <div className="space-y-4">
          <div className="text-xs text-muted flex items-center justify-between">
            <span>
              Showing {replies.length} of {totalRepliesCount} replies
            </span>
            <span className="flex items-center gap-1.5 text-[var(--badge-success-text)] font-medium">
              <ShieldCheck size={14} /> Stop-On-Reply Active
            </span>
          </div>

          <Card className="divide-y divide-border overflow-hidden transition-colors duration-150 hover:border-borderStrong">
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
