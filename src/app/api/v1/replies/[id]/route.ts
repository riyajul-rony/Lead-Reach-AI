import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { getInboxThreadDetail } from "@/server/email/inbox-reply-service";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const backfill = req.nextUrl.searchParams.get("backfill") === "1";

  const detail = await getInboxThreadDetail(session.user.id, id, {
    attemptImapBackfill: backfill,
  });
  if (!detail) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  }

  return NextResponse.json({ success: true, data: detail });
}
