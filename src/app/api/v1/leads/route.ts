import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { listUserLeads, normalizeLeadPageSize } from "@/server/leads/lead-service";

export async function GET(req: NextRequest) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const searchId = searchParams.get("search_id") || undefined;
  const q = searchParams.get("q") || undefined;
  const source = searchParams.get("source") || undefined;
  const emailStatus = searchParams.get("email_status") || undefined;
  const listId = searchParams.get("list_id") || undefined;
  const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
  const rawPageSize = searchParams.get("pageSize") ?? searchParams.get("limit");
  const pageSize = rawPageSize ? normalizeLeadPageSize(rawPageSize) : 50;

  const result = await listUserLeads(session.user.id, {
    page,
    pageSize,
    searchId,
    q,
    source,
    emailStatus,
    listId,
  });

  return NextResponse.json({
    data: {
      leads: result.leads,
      total: result.total,
      pagination: {
        page: result.page,
        pageSize: result.pageSize,
        total: result.total,
        totalPages: result.totalPages,
      },
    },
  });
}
