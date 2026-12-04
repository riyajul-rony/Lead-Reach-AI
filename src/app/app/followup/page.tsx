import Link from "next/link";
import type { Prisma } from "@/generated/prisma/client";
import { Plus, ArrowRight, Mail } from "lucide-react";
import { requireUser } from "@/server/auth/guards";
import { db } from "@/server/db";
import { activeCampaignWhere } from "@/server/email/campaign-filters";
import { getCampaignFollowUpBlockStatus } from "@/server/email/account-service";
import { Pagination } from "@/components/pagination";
import { PageHeader } from "@/components/ui/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

export const metadata = {
  title: "Followup Sequences — Lead Reach AI",
  description: "Automate sequence followup emails in the same thread until the prospect replies.",
};

export default async function FollowupOverviewPage({
  searchParams,
}: {
  searchParams?: Promise<{ page?: string }>;
}) {
  const user = await requireUser();

  const sp = searchParams ? await searchParams : {};
  const parsedPage = parseInt(sp.page || "1", 10);
  const currentPage = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const pageSize = 50;
  const skip = (currentPage - 1) * pageSize;

  const [userCampaigns, totalCampaignsCount] = await Promise.all([
    db.outreach_campaigns.findMany({
      where: activeCampaignWhere({ user_id: user.id }),
      take: pageSize,
      skip,
      orderBy: { created_at: "desc" },
      select: {
        id: true,
        name: true,
        status: true,
        mode: true,
        source_ref: true,
        created_at: true,
      } satisfies Prisma.outreach_campaignsSelect,
    }),
    db.outreach_campaigns.count({ where: activeCampaignWhere({ user_id: user.id }) }),
  ]);

  const campaignIds = userCampaigns.map((c: { id: string }) => c.id);
  const [stepRows, linkRows, userAccounts] = await Promise.all([
    campaignIds.length > 0
      ? db.campaign_steps.findMany({
          where: { campaign_id: { in: campaignIds } },
          select: {
            campaign_id: true,
            step_no: true,
          } satisfies Prisma.campaign_stepsSelect,
        })
      : Promise.resolve([]),
    campaignIds.length > 0 && db.outreach_campaign_accounts?.findMany
      ? db.outreach_campaign_accounts.findMany({
          where: { campaign_id: { in: campaignIds } },
          select: { campaign_id: true, email_account_id: true },
        })
      : Promise.resolve([]),
    campaignIds.length > 0
      ? db.email_accounts.findMany({
          where: { user_id: user.id },
          select: {
            id: true,
            from_email: true,
            provider: true,
            status: true,
            last_error: true,
            imap_check_status: true,
            imap_check_error: true,
            reply_inbox_account_id: true,
          },
        })
      : Promise.resolve([]),
  ]);

  const stepCountMap = new Map<string, number>();
  for (const row of stepRows) {
    stepCountMap.set(row.campaign_id, (stepCountMap.get(row.campaign_id) || 0) + 1);
  }

  const accountsById = new Map<string, any>(userAccounts.map((a: any) => [a.id, a]));
  for (const [id, a] of accountsById.entries()) {
    if (a.reply_inbox_account_id && !a.reply_inbox) {
      accountsById.set(id, { ...a, reply_inbox: accountsById.get(a.reply_inbox_account_id) || null });
    }
  }
  const campaignAccountIdsMap = new Map<string, string[]>();
  for (const l of linkRows || []) {
    if (!l?.campaign_id || !l?.email_account_id) continue;
    const arr = campaignAccountIdsMap.get(l.campaign_id) || [];
    arr.push(l.email_account_id);
    campaignAccountIdsMap.set(l.campaign_id, arr);
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Followup Sequences"
        description="Automatically sends follow-ups in the same email thread with In-Reply-To headers. Stops immediately when a reply is detected."
        actions={
          <Link href="/app/outreach/new">
            <Button variant="primary" size="sm" icon={<Plus size={14} />}>
              New Sequence
            </Button>
          </Link>
        }
      />

      {userCampaigns.length === 0 ? (
        <div className="max-w-lg mx-auto">
          <EmptyState
            icon={<Mail size={20} />}
            title="No Campaigns Configured"
            description="Followup sequences attach directly to outreach campaigns. Create an outreach campaign first to start automating thread followups."
            actionLabel="Create Outreach Campaign"
            actionHref="/app/outreach/new"
            actionIcon={<Plus size={14} />}
          />
        </div>
      ) : (
        <div className="rounded-[8px] border border-border bg-surface p-5 space-y-4 transition-colors duration-150 hover:border-borderStrong">
          <div className="divide-y divide-border">
            {userCampaigns.map((c: any) => {
              const stepCount = stepCountMap.get(c.id) || 0;
              const hasSteps = stepCount > 0;
              const linkedIds = campaignAccountIdsMap.get(c.id) || [];
              const fallbackIds: string[] = Array.isArray(c.source_ref?.sender_account_ids)
                ? c.source_ref.sender_account_ids
                : [];
              const effectiveIds = linkedIds.length > 0 ? linkedIds : fallbackIds;
              const campaignMailboxes = effectiveIds.map((id) => accountsById.get(id)).filter(Boolean);
              const blockStatus = getCampaignFollowUpBlockStatus(campaignMailboxes, stepCount);

              return (
                <div
                  key={c.id}
                  className="py-3.5 first:pt-0 last:pb-0 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium text-sm text-fg">
                        {`${c.name} Sequence`}
                      </span>
                      {hasSteps ? (
                        <>
                          {blockStatus.blocked ? (
                            <Badge variant="danger" size="sm" dot>
                              Follow-ups Blocked
                            </Badge>
                          ) : (
                            <Badge variant="success" size="sm" dot>
                              active
                            </Badge>
                          )}
                          <Badge variant="neutral" size="sm">
                            {stepCount} {stepCount === 1 ? "Step" : "Steps"}
                          </Badge>
                        </>
                      ) : (
                        <Badge variant="neutral" size="sm">
                          No follow-up sequence (0 steps)
                        </Badge>
                      )}
                      <Badge variant="neutral" size="sm" className="text-[10px] uppercase font-mono">
                        {c.mode}
                      </Badge>
                    </div>
                    <div className="text-xs text-muted mt-1">
                      Campaign: <strong className="text-fg">{c.name}</strong> • Status: {c.status}
                    </div>
                    {blockStatus.blocked && blockStatus.errorMessage && (
                      <div className="mt-1.5 text-xs text-red-600 dark:text-red-400">
                        {blockStatus.errorMessage}{" "}
                        <Link href="/app/email-accounts" className="underline font-medium">
                          Fix in Email Accounts
                        </Link>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <Link href={`/app/followup/${c.id}`}>
                      <Button variant={hasSteps ? "secondary" : "primary"} size="sm" icon={hasSteps ? <ArrowRight size={13} /> : <Plus size={13} />}>
                        {hasSteps ? "Configure Steps" : "Add Follow-ups"}
                      </Button>
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>

          <Pagination
            currentPage={currentPage}
            totalCount={totalCampaignsCount}
            pageSize={pageSize}
            basePath="/app/followup"
            searchParams={sp}
          />
        </div>
      )}
    </div>
  );
}
