"use client";

import dynamic from "next/dynamic";
import { CampaignSetupSkeleton } from "./campaign-setup-skeleton";

const DynamicCampaignSetupForm = dynamic(
  () => import("./campaign-setup-form").then((mod) => mod.CampaignSetupForm),
  {
    loading: () => <CampaignSetupSkeleton />,
  }
);

export function CampaignSetupFormLoader({
  provider,
  trialExpired = false,
}: {
  provider: string;
  trialExpired?: boolean;
}) {
  return <DynamicCampaignSetupForm provider={provider} trialExpired={trialExpired} />;
}
