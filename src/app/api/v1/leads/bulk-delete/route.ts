import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import {
  BULK_DELETE_MAX_LEADS,
  deleteUserLeads,
  getRunningCampaignConflictsForLeads,
} from "@/server/leads/lead-service";

const bulkDeleteSchema = z.object({
  ids: z
    .array(z.string().trim().min(1))
    .min(1, "Select at least one lead")
    .max(BULK_DELETE_MAX_LEADS, `Cannot delete more than ${BULK_DELETE_MAX_LEADS} leads at once`),
  checkOnly: z.boolean().optional().default(false),
});

export async function POST(req: NextRequest) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = bulkDeleteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid bulk delete request" },
      { status: 400 }
    );
  }

  const { ids, checkOnly } = parsed.data;

  if (checkOnly) {
    const conflicts = await getRunningCampaignConflictsForLeads(session.user.id, ids);
    return NextResponse.json({ data: { conflicts } });
  }

  try {
    const result = await deleteUserLeads(session.user.id, ids);
    return NextResponse.json({ data: result });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to delete leads";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
