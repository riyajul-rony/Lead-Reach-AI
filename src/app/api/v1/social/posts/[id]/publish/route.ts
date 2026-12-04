import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { db, scoped } from "@/server/db";
import { getSocialProvider } from "@/server/providers/social/registry";
import {
  SocialReconnectRequiredError,
  ensureValidSocialToken,
  handleSocialPublishError,
} from "@/server/providers/social/token-service";
import { trackUsageIncrement } from "@/server/billing/usage-tracker";
import { assertTrialActive, isTrialExpiredError } from "@/server/billing/trial";
import { trialExpiredJsonResponse } from "@/server/billing/trial-response";

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    await assertTrialActive(session.user.id);
  } catch (err) {
    if (isTrialExpiredError(err)) {
      return trialExpiredJsonResponse(err);
    }
    throw err;
  }

  const { id } = await params;

  const postRun = await db.post_runs.findFirst({
    where: scoped(session.user.id, { id }),
    include: {
      campaign: {
        include: { social_account: true },
      },
    },
  });

  if (!postRun) {
    return NextResponse.json({ error: "Post run not found" }, { status: 404 });
  }

  // Find social account belonging strictly to current tenant
  let socialAccount = postRun.campaign?.social_account;
  if (!socialAccount && postRun.campaign?.social_account_id) {
    socialAccount = await db.social_accounts.findFirst({
      where: scoped(session.user.id, { id: postRun.campaign.social_account_id }),
    });
  }
  if (!socialAccount) {
    socialAccount = await db.social_accounts.findFirst({
      where: scoped(session.user.id),
    });
  }

  if (!socialAccount) {
    return NextResponse.json(
      { error: "No connected social account found. Please connect your Facebook, Instagram, or LinkedIn account first." },
      { status: 400 }
    );
  }

  const isDevOrTest =
    process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test";
  const providerId = socialAccount.provider || "facebook";
  const externalId = socialAccount.external_id || (isDevOrTest ? "demo_page_id" : "");

  if (!externalId) {
    const errMsg = "Social account is missing a valid external page/profile ID. Please reconnect your account.";
    await db.post_runs.update({
      where: scoped(session.user.id, { id }),
      data: { status: "failed", error_message: errMsg },
    });
    return NextResponse.json({ error: errMsg }, { status: 400 });
  }

  let token = "";
  try {
    const validated = await ensureValidSocialToken(socialAccount);
    token = validated.token;
  } catch (err: any) {
    const errMsg =
      err instanceof SocialReconnectRequiredError
        ? err.message
        : "Social account requires reconnection. Please reconnect via Official OAuth.";
    await db.post_runs.update({
      where: scoped(session.user.id, { id }),
      data: { status: "failed", error_message: errMsg },
    });
    return NextResponse.json(
      { error: errMsg, needsReconnect: true },
      { status: 400 }
    );
  }

  try {
    const provider = getSocialProvider(providerId);
    const fullCaption = `${postRun.caption || ""}\n\n${(postRun.hashtags || []).join(" ")}`.trim();
    const resolvedImageUrl =
      postRun.image_url ||
      (postRun.status !== "published" && !postRun.external_post_id ? postRun.external_url : null) ||
      undefined;

    const publishResult = await provider.publish(token, externalId, {
      caption: fullCaption,
      imageUrl: resolvedImageUrl,
    });

    const updated = await db.post_runs.update({
      where: scoped(session.user.id, { id }),
      data: {
        status: "published",
        image_url: resolvedImageUrl || null,
        external_post_id: publishResult.externalId,
        external_url: publishResult.url || null,
        approved_at: new Date(),
        finished_at: new Date(),
      },
    });

    trackUsageIncrement(session.user.id, "monthly_social_posts", 1).catch(() => null);

    return NextResponse.json({
      success: true,
      data: updated,
      message: `Successfully published to ${providerId.toUpperCase()}!`,
    });
  } catch (err: any) {
    const markedReconnect = await handleSocialPublishError(socialAccount.id, err);
    await db.post_runs.update({
      where: scoped(session.user.id, { id }),
      data: {
        status: "failed",
        error_message: err.message || "Failed to publish",
      },
    });
    return NextResponse.json(
      {
        error: err.message || "Publishing failed",
        ...(markedReconnect ? { needsReconnect: true } : {}),
      },
      { status: markedReconnect ? 400 : 500 }
    );
  }
}
