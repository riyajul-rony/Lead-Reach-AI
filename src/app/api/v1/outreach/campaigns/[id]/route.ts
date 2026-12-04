import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import {
  CampaignConflictError,
  CampaignNotFoundError,
  getCampaignDetails,
  updateCampaignStatus,
  updateDraftCampaign,
  deleteCampaign,
} from "@/server/email/campaign-service";
import { LegalAcknowledgementRequiredError } from "@/server/legal/acknowledgement";
import { WorkspaceSendingPausedError } from "@/server/workspace/sending-control";
import { isTrialExpiredError } from "@/server/billing/trial";
import { trialExpiredJsonResponse } from "@/server/billing/trial-response";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const details = await getCampaignDetails(session.user.id, id);

  if (!details) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  return NextResponse.json({ data: details });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  try {
    const body = await req.json();
    const isStatusOnlyUpdate =
      body &&
      typeof body === "object" &&
      typeof body.status === "string" &&
      Object.keys(body).length === 1;

    if (isStatusOnlyUpdate) {
      if (body.status === "running" && !session.user.email_verified_at) {
        return NextResponse.json(
          {
            error: "Please verify your email address before launching outreach campaigns.",
            code: "EMAIL_NOT_VERIFIED",
          },
          { status: 403 }
        );
      }
      const updated = await updateCampaignStatus(session.user.id, id, body.status);
      return NextResponse.json({ data: updated });
    }

    if (body?.launchNow && !session.user.email_verified_at) {
      return NextResponse.json(
        {
          error: "Please verify your email address before creating or launching outreach campaigns.",
          code: "EMAIL_NOT_VERIFIED",
        },
        { status: 403 }
      );
    }

    const updatedDraft = await updateDraftCampaign(session.user.id, id, body);
    return NextResponse.json({ data: updatedDraft });
  } catch (err: unknown) {
    if (err instanceof CampaignNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    if (err instanceof CampaignConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (isTrialExpiredError(err)) {
      return trialExpiredJsonResponse(err);
    }
    if (err instanceof WorkspaceSendingPausedError) {
      return NextResponse.json(
        {
          error: err.message,
          code: err.code,
          reason: err.reason,
        },
        { status: 423 }
      );
    }
    if (err instanceof LegalAcknowledgementRequiredError) {
      return NextResponse.json(
        {
          error: err.message,
          code: err.code,
          termsVersion: err.termsVersion,
        },
        { status: 422 }
      );
    }
    const msg = err instanceof Error ? err.message : "Failed to update campaign";
    if (msg === "Campaign not found") {
      return NextResponse.json({ error: msg }, { status: 404 });
    }
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  try {
    await deleteCampaign(session.user.id, id);
    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    if (err instanceof CampaignNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    const msg = err instanceof Error ? err.message : "Failed to delete campaign";
    if (msg === "Campaign not found") {
      return NextResponse.json({ error: msg }, { status: 404 });
    }
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
