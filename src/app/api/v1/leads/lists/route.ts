import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import { getSessionUser } from "@/server/auth/session";
import {
  LeadListConflictError,
  createLeadList,
  listUserLeadLists,
} from "@/server/leads/lead-list-service";

export async function GET() {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const lists = await listUserLeadLists(session.user.id);
  return NextResponse.json({ data: { lists } });
}

export async function POST(req: NextRequest) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  try {
    const list = await createLeadList(session.user.id, String(body?.name ?? ""));
    return NextResponse.json({ data: { list } }, { status: 201 });
  } catch (err: unknown) {
    if (err instanceof LeadListConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (err instanceof ZodError) {
      return NextResponse.json({ error: err.issues[0]?.message || "Invalid list name" }, { status: 400 });
    }
    const msg = err instanceof Error ? err.message : "Failed to create lead list";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
