import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { db } from "@/server/db";
import { activeCampaignWhere } from "@/server/email/campaign-filters";
import { getCampaignSequence, saveCampaignSequence } from "@/server/email/sequence-service";
import { isPrismaInvalidUuidError, shouldRejectInvalidUuid } from "@/lib/route-id";

async function findOwnedCampaign(id: string, userId: string) {
  if (shouldRejectInvalidUuid(id)) return null;
  try {
    return await db.outreach_campaigns.findFirst({
      where: activeCampaignWhere({ id, user_id: userId }),
    });
  } catch (err) {
    if (isPrismaInvalidUuidError(err)) return null;
    throw err;
  }
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const campaign = await findOwnedCampaign(id, session.user.id);

  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  const seq = await getCampaignSequence(id);
  return NextResponse.json({ data: seq });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const campaign = await findOwnedCampaign(id, session.user.id);

  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  try {
    const body = await req.json();
    const saved = await saveCampaignSequence(
      session.user.id,
      id,
      body.name,
      body.steps || []
    );
    return NextResponse.json({ data: saved });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Failed to save sequence";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
