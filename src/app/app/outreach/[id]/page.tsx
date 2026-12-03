import Link from "next/link";
import { Suspense } from "react";
import { ArrowLeft } from "lucide-react";
import { requireUser } from "@/server/auth/guards";
import { getCampaignDetails } from "@/server/email/campaign-service";
import { CampaignDetailClient } from "./campaign-detail-client";
import { OutreachTabs } from "@/components/outreach/outreach-tabs";

export const metadata = {
  title: "Campaign Details — Lead Reach AI",
  description: "Real-time metrics, sent logs, and sender inbox health.",
};

export default async function OutreachCampaignDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const user = await requireUser();

  const initialData = await getCampaignDetails(user.id, id);

  if (!initialData) {
    return (
      <div className="mx-auto max-w-6xl py-12 text-center space-y-4">
        <h2 className="text-xl font-bold">Campaign Not Found</h2>
        <p className="text-xs text-muted">The requested campaign does not exist or you do not have permission.</p>
        <Link href="/app/outreach" className="btn btn-ghost text-xs">
          <ArrowLeft size={14} /> Back to Campaigns
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-8 pb-16">
      <Suspense fallback={<div className="h-11 border-b border-border" />}>
        <OutreachTabs activeTab="campaigns" />
      </Suspense>
      <CampaignDetailClient campaignId={id} initialData={initialData} />
    </div>
  );
}
