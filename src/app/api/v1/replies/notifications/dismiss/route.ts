import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { db } from "@/server/db";

export async function POST(req: NextRequest) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let notificationId: string | undefined;
  try {
    const body = await req.json();
    if (typeof body?.id === "string" && body.id.trim()) {
      notificationId = body.id.trim();
    }
  } catch {}

  await db.notifications.updateMany({
    where: {
      user_id: session.user.id,
      read_at: null,
      ...(notificationId
        ? { id: notificationId }
        : {
            type: {
              in: [
                "scheduled_reply_held_replied",
                "scheduled_reply_held_unsubscribed",
                "scheduled_reply_held_bounced",
              ],
            },
          }),
    },
    data: { read_at: new Date() },
  });

  return NextResponse.json({ success: true });
}
