import { CampaignSetupSkeleton } from "@/components/social/campaign-setup-skeleton";

export default function NewSocialCampaignLoading() {
  return (
    <div className="space-y-6">
      <div className="h-4 w-40 rounded bg-bg-subtle animate-pulse" />
      <div className="space-y-2 animate-pulse">
        <div className="h-7 w-60 rounded bg-bg-subtle" />
        <div className="h-4 w-80 max-w-full rounded bg-bg-subtle" />
      </div>
      <CampaignSetupSkeleton />
    </div>
  );
}
