import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PlatformCampaignsList } from "@/components/social/platform-campaigns-list";
import { NewSocialCampaignButton } from "@/components/social/new-social-campaign-button";
import { requireUser } from "@/server/auth/guards";
import { PageHeader } from "@/components/ui/page-header";

export default async function PlatformCampaignsPage({
  params,
}: {
  params: Promise<{ provider: string }>;
}) {
  await requireUser();
  const { provider } = await params;
  const platformName = provider.charAt(0).toUpperCase() + provider.slice(1);

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2 text-xs text-muted">
        <Link
          href="/app/social"
          className="hover:text-fg transition-colors flex items-center gap-1.5 font-medium"
        >
          <ArrowLeft size={14} /> Back to Social Hub
        </Link>
      </div>

      <PageHeader
        title={`${platformName} Campaigns`}
        description={`Active posting schedules and automated content for your ${platformName} accounts.`}
        actions={
          <NewSocialCampaignButton
            href={`/app/social/${provider}/new`}
            label={`Create ${platformName} Campaign`}
          />
        }
      />

      {/* Dynamic Campaign List */}
      <PlatformCampaignsList provider={provider} />
    </div>
  );
}
