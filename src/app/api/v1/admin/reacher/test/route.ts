import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { hasPermission } from "@/server/auth/permissions";
import { testReacherConnection } from "@/server/providers/leads/reacher";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const session = await getSessionUser();
  if (!session || !hasPermission(session.user.role, "settings.manage")) {
    return NextResponse.json(
      { error: "Forbidden: settings.manage permission required" },
      { status: 403 }
    );
  }

  let body: any = {};
  try {
    body = await req.json().catch(() => ({}));
  } catch {
    body = {};
  }

  const result = await testReacherConnection({
    baseUrl: typeof body?.baseUrl === "string" ? body.baseUrl : undefined,
    apiSecret: typeof body?.apiSecret === "string" ? body.apiSecret : undefined,
    fromEmail: typeof body?.fromEmail === "string" ? body.fromEmail : undefined,
    helloName: typeof body?.helloName === "string" ? body.helloName : undefined,
    testEmail: typeof body?.testEmail === "string" ? body.testEmail : undefined,
  });

  return NextResponse.json({ data: result });
}
