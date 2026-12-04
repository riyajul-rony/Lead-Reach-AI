import { Suspense } from "react";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { CampaignSetupFormLoader } from "@/components/social/campaign-setup-form-loader";
import { CampaignSetupSkeleton } from "@/components/social/campaign-setup-skeleton";
import { requireUser } from "@/server/auth/guards";
import { getTrialStatus } from "@/server/billing/trial";
import { PageHeader } from "@/components/ui/page-header";

export const metadata = {
  title: "New Campaign — Lead Reach AI Social",
  description: "Configure new automated social posting campaign.",
};

async function TrialGatedCampaignForm({
  provider,
  userId,
}: {
  provider: string;
  userId: string;
}) {
  const trialStatus = await getTrialStatus(userId).catch(() => null);
  const trialExpired = trialStatus?.status === "expired";
  return <CampaignSetupFormLoader provider={provider} trialExpired={trialExpired} />;
}

export default async function NewCampaignPage({
  params,
}: {
  params: Promise<{ provider: string }>;
}) {
  const [user, { provider }] = await Promise.all([requireUser(), params]);
  const platformName = provider.charAt(0).toUpperCase() + provider.slice(1);

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2 text-xs text-muted">
        <Link
          href={`/app/social/${provider}`}
          className="hover:text-fg transition-colors flex items-center gap-1.5 font-medium"
        >
          <ArrowLeft size={14} /> Back to {platformName} Campaigns
        </Link>
      </div>

      <PageHeader
        title={`Create ${platformName} Campaign`}
        description="Configure content directives, visual style, daily schedule, and post preview."
      />

      <Suspense fallback={<CampaignSetupSkeleton />}>
        <TrialGatedCampaignForm provider={provider} userId={user.id} />
      </Suspense>
    </div>
  );
}
