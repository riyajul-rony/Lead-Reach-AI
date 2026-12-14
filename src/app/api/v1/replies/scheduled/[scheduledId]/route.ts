import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { cancelScheduledReply, updateScheduledReply } from "@/server/email/inbox-reply-service";

const patchScheduledSchema = z.object({
  bodyText: z.string().min(1).max(100_000).optional(),
  subject: z.string().max(500).optional(),
  scheduledFor: z.string().optional(),
  userTimezone: z.string().max(64).optional(),
  resumeIfHeld: z.boolean().optional(),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ scheduledId: string }> }
) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { scheduledId } = await params;
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = patchScheduledSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid update payload" },
      { status: 400 }
    );
  }

  const res = await updateScheduledReply({
    userId: session.user.id,
    scheduledId,
    ...parsed.data,
  });

  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }

  return NextResponse.json({ success: true, data: res.scheduledReply });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ scheduledId: string }> }
) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { scheduledId } = await params;
  const res = await cancelScheduledReply(session.user.id, scheduledId);
  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }

  return NextResponse.json({ success: true, data: res.scheduledReply });
}
