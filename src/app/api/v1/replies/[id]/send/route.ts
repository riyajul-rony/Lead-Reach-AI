import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { sendOrScheduleInboxReply } from "@/server/email/inbox-reply-service";

const sendReplySchema = z.object({
  bodyText: z.string().min(1, "Reply body is required").max(100_000),
  subject: z.string().max(500).optional(),
  mode: z.enum(["now", "schedule"]),
  scheduledFor: z.string().optional(),
  userTimezone: z.string().max(64).optional(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = sendReplySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid reply payload" },
      { status: 400 }
    );
  }

  const result = await sendOrScheduleInboxReply({
    userId: session.user.id,
    anchorMessageId: id,
    bodyText: parsed.data.bodyText,
    subject: parsed.data.subject,
    mode: parsed.data.mode,
    scheduledFor: parsed.data.scheduledFor,
    userTimezone: parsed.data.userTimezone,
  });

  if (!result.ok) {
    return NextResponse.json(
      {
        error: result.error,
        disconnected: "disconnected" in result ? Boolean(result.disconnected) : false,
      },
      { status: result.status }
    );
  }

  return NextResponse.json({ success: true, data: result });
}
