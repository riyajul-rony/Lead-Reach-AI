import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import {
  duplicateOutreachTemplate,
  TemplateNotFoundError,
  TemplateWorkspaceForbiddenError,
} from "@/server/email/template-library-service";

export async function POST(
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
    const template = await duplicateOutreachTemplate(session.user.id, id, workspaceId);
    return NextResponse.json({ data: { template } }, { status: 201 });
  } catch (err: any) {
    if (err instanceof TemplateWorkspaceForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof TemplateNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json({ error: err?.message || "Failed to duplicate template" }, { status: 500 });
  }
}
