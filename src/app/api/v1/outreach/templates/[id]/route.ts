import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import {
  deleteOutreachTemplate,
  getOutreachTemplateById,
  TemplateNotFoundError,
  TemplateWorkspaceForbiddenError,
  updateOutreachTemplate,
  updateTemplateInputSchema,
} from "@/server/email/template-library-service";

function handleTemplateRouteError(err: any, fallbackMessage: string) {
  if (err instanceof TemplateWorkspaceForbiddenError) {
    return NextResponse.json({ error: err.message }, { status: 403 });
  }
  if (err instanceof TemplateNotFoundError) {
    return NextResponse.json({ error: err.message }, { status: 404 });
  }
  return NextResponse.json({ error: err?.message || fallbackMessage }, { status: 500 });
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const workspaceId = new URL(req.url).searchParams.get("workspaceId") || undefined;

  try {
    const template = await getOutreachTemplateById(session.user.id, id, workspaceId);
    return NextResponse.json({ data: { template } });
  } catch (err: any) {
    return handleTemplateRouteError(err, "Failed to load template");
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = updateTemplateInputSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid template update payload" },
      { status: 400 }
    );
  }

  try {
    const template = await updateOutreachTemplate(session.user.id, id, parsed.data);
    return NextResponse.json({ data: { template } });
  } catch (err: any) {
    return handleTemplateRouteError(err, "Failed to update template");
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const workspaceId = new URL(req.url).searchParams.get("workspaceId") || undefined;

  try {
    const res = await deleteOutreachTemplate(session.user.id, id, workspaceId);
    return NextResponse.json({ data: res });
  } catch (err: any) {
    return handleTemplateRouteError(err, "Failed to delete template");
  }
}
