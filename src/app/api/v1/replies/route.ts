import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { listInboxReplies } from "@/server/email/inbox-reply-service";
import { VALID_REPLY_CATEGORIES } from "@/server/ai/reply-classifier";

export async function GET(req: NextRequest) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const sp = req.nextUrl.searchParams;
  const page = Math.max(1, parseInt(sp.get("page") || "1", 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(sp.get("pageSize") || "50", 10) || 50));
  const rawCategory = sp.get("category") || "all";
  const category =
    rawCategory === "all" || (VALID_REPLY_CATEGORIES as readonly string[]).includes(rawCategory)
      ? rawCategory
      : "all";
  const campaignId = sp.get("campaignId") || "all";

  const data = await listInboxReplies({
    userId: session.user.id,
    page,
    pageSize,
    category,
    campaignId,
  });

  return NextResponse.json({ success: true, data });
}
