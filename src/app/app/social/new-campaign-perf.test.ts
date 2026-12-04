import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NewSocialCampaignButton } from "@/components/social/new-social-campaign-button";
import { CampaignSetupSkeleton } from "@/components/social/campaign-setup-skeleton";
import NewSocialCampaignLoading from "@/app/app/social/[provider]/new/loading";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    prefetch: vi.fn(),
  }),
}));

describe("Prompt 28: Social New Campaign instant button, loading boundary & code splitting", () => {
  it("renders NewSocialCampaignButton with non-blocking button semantics", () => {
    const html = renderToStaticMarkup(
      React.createElement(NewSocialCampaignButton, {
        href: "/app/social/facebook/new",
        label: "New Campaign",
      })
    );
    expect(html).toContain("New Campaign");
    expect(html).toContain("button");
  });

  it("renders loading skeleton boundary cleanly for instant transition feedback", () => {
    const skeletonHtml = renderToStaticMarkup(React.createElement(CampaignSetupSkeleton));
    expect(skeletonHtml).toContain("Loading campaign form");

    const routeLoadingHtml = renderToStaticMarkup(React.createElement(NewSocialCampaignLoading));
    expect(routeLoadingHtml).toContain("Loading campaign form");
  });
});
