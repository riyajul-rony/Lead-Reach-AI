import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { sanitizeAccount } from "@/server/email/account-service";
import { resumePausedEmailAccount } from "@/server/email/deliverability-pause";

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  try {
    const updated = await resumePausedEmailAccount(session.user.id, id);
    return NextResponse.json({ data: sanitizeAccount(updated) });
  } catch (err: any) {
    const msg = err?.message || "Failed to resume email account";
    const status = msg.includes("not found") ? 404 : 400;
    return NextResponse.json({ error: msg }, { status });
  }
}
