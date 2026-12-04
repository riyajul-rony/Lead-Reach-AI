import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, AlertTriangle } from "lucide-react";
import { requireUser } from "@/server/auth/guards";
import { getTrialStatus } from "@/server/billing/trial";
import { getDraftCampaignForWizard } from "@/server/email/campaign-service";
import { OutreachWizard, type DraftCampaignWizardData } from "./outreach-wizard";
import { OutreachTabs } from "@/components/outreach/outreach-tabs";

export const metadata = {
  title: "New Outreach Campaign — Lead Reach AI",
  description: "Configure rotating sender inboxes, personalized AI copy, and safety limits.",
};

function WizardSkeleton() {
  return (
    <div className="space-y-6 animate-pulse">
      <div className="h-8 w-64 bg-bgSubtle rounded-lg" />
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="h-14 bg-bgSubtle rounded-lg" />
        ))}
      </div>
      <div className="rounded-xl border border-border bg-surface p-8 h-96" />
    </div>
  );
}

export default async function NewOutreachCampaignPage({
  searchParams,
}: {
  searchParams?: Promise<{ campaign_id?: string }>;
}) {
  const user = await requireUser();
  const sp = searchParams ? await searchParams : {};
  const draftId = typeof sp?.campaign_id === "string" ? sp.campaign_id.trim() : "";

  let initialDraftCampaign: DraftCampaignWizardData | null = null;
  let nonDraftError: { status: string; id: string } | null = null;

  if (draftId) {
    const draftRes = await getDraftCampaignForWizard(user.id, draftId);
    if (!draftRes) {
      notFound();
    }
    if ("nonDraftStatus" in draftRes) {
      nonDraftError = { status: draftRes.nonDraftStatus, id: draftRes.campaignId };
    } else {
      initialDraftCampaign = draftRes.campaign as DraftCampaignWizardData;
    }
  }

  const trialStatus = await getTrialStatus(user.id).catch(() => null);
  const trialExpired = trialStatus?.status === "expired";

  return (
    <div className="space-y-6 pb-16">
      <Suspense fallback={<div className="h-11 border-b border-border" />}>
        <OutreachTabs activeTab="campaigns" />
      </Suspense>

      {/* Top Navigation */}
      <div className="flex items-center gap-2 text-xs text-muted">
        <Link
          href="/app/outreach"
          className="hover:text-fg transition-colors flex items-center gap-1.5 font-medium"
        >
          <ArrowLeft size={14} /> Back to Campaigns
        </Link>
      </div>

      {nonDraftError ? (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-5 text-xs space-y-2 text-amber-900 dark:text-amber-200">
          <div className="font-semibold flex items-center gap-2 text-sm">
            <AlertTriangle size={16} /> Only draft campaigns can be edited in the wizard
          </div>
          <p>
            This campaign currently has status <strong>{nonDraftError.status}</strong>.{" "}
            <Link href={`/app/outreach/${nonDraftError.id}`} className="underline font-semibold">
              View campaign details →
            </Link>
          </p>
        </div>
      ) : (
        <Suspense fallback={<WizardSkeleton />}>
          <OutreachWizard
            trialExpired={trialExpired}
            initialDraftCampaign={initialDraftCampaign}
          />
        </Suspense>
      )}
    </div>
  );
}
