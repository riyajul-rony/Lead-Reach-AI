import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import { getSessionUser } from "@/server/auth/session";
import {
  LeadListConflictError,
  LeadListNotFoundError,
  deleteLeadList,
  renameLeadList,
} from "@/server/leads/lead-list-service";

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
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

  const { id } = await params;
  try {
    const list = await renameLeadList(session.user.id, id, String(body?.name ?? ""));
    return NextResponse.json({ data: { list } });
  } catch (err: unknown) {
    if (err instanceof LeadListNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    if (err instanceof LeadListConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    if (err instanceof ZodError) {
      return NextResponse.json({ error: err.issues[0]?.message || "Invalid list name" }, { status: 400 });
    }
    const msg = err instanceof Error ? err.message : "Failed to rename list";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  try {
    const res = await deleteLeadList(session.user.id, id);
    return NextResponse.json({ data: res });
  } catch (err: unknown) {
    if (err instanceof LeadListNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    const msg = err instanceof Error ? err.message : "Failed to delete list";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
