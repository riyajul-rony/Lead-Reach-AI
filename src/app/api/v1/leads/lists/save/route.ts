import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import { getSessionUser } from "@/server/auth/session";
import {
  LeadListConflictError,
  LeadListNotFoundError,
  saveLeadsToList,
  saveLeadsToListSchema,
} from "@/server/leads/lead-list-service";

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

  const parsed = saveLeadsToListSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid save-to-list request" },
      { status: 400 }
    );
  }

  try {
    const result = await saveLeadsToList(session.user.id, parsed.data);
    return NextResponse.json({ data: result });
  } catch (err: unknown) {
    if (err instanceof LeadListNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    if (err instanceof LeadListConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (err instanceof ZodError) {
      return NextResponse.json({ error: err.issues[0]?.message || "Invalid input" }, { status: 400 });
    }
    const msg = err instanceof Error ? err.message : "Failed to save leads to list";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
