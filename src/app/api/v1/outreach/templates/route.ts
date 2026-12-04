import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import {
  createOutreachTemplate,
  createTemplateInputSchema,
  listOutreachTemplates,
  TemplateNotFoundError,
  TemplateWorkspaceForbiddenError,
} from "@/server/email/template-library-service";

export async function GET(req: NextRequest) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const workspaceId = searchParams.get("workspaceId") || undefined;
  const search = searchParams.get("q") || undefined;
  const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
  const pageSize = Math.max(1, Math.min(parseInt(searchParams.get("pageSize") || "20", 10) || 20, 50));

  try {
    const data = await listOutreachTemplates(session.user.id, {
      workspaceId,
      search,
      page,
      pageSize,
    });
    return NextResponse.json({ data });
  } catch (err: any) {
    if (err instanceof TemplateNotFoundError || err instanceof TemplateWorkspaceForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json({ error: err?.message || "Failed to load templates" }, { status: 500 });
  }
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

  const parsed = createTemplateInputSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid template payload" },
      { status: 400 }
    );
  }

  try {
    const template = await createOutreachTemplate(session.user.id, parsed.data);
    return NextResponse.json({ data: { template } }, { status: 201 });
  } catch (err: any) {
    if (err instanceof TemplateNotFoundError || err instanceof TemplateWorkspaceForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json({ error: err?.message || "Failed to save template" }, { status: 500 });
  }
}
