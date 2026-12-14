import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { hasPermission } from "@/server/auth/permissions";
import { recordAuditLog } from "@/server/audit";
import {
  getReacherAdminConfig,
  saveReacherAdminConfig,
} from "@/server/providers/leads/reacher";

export const dynamic = "force-dynamic";

const updateSchema = z.object({
  baseUrl: z
    .string()
    .trim()
    .url("Please enter a valid HTTP/HTTPS Reacher URL")
    .refine((val) => /^https?:\/\//i.test(val), "Reacher URL must start with http:// or https://")
    .optional(),
  apiSecret: z.string().trim().optional(),
  clearSecret: z.boolean().optional(),
  enabled: z.boolean().optional(),
  fromEmail: z.string().trim().email("From Email must be a valid email address").optional(),
  helloName: z.string().trim().min(1, "Hello Name cannot be empty").optional(),
  creditsPerVerification: z.number().int().min(0).max(100).optional(),
});

export async function GET() {
  const session = await getSessionUser();
  if (!session || !hasPermission(session.user.role, "settings.manage")) {
    return NextResponse.json(
      { error: "Forbidden: settings.manage permission required" },
      { status: 403 }
    );
  }

  const config = await getReacherAdminConfig();
  return NextResponse.json({ data: config });
}

async function handleSave(req: NextRequest) {
  const session = await getSessionUser();
  if (!session || !hasPermission(session.user.role, "settings.manage")) {
    return NextResponse.json(
      { error: "Forbidden: settings.manage permission required" },
      { status: 403 }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON format" }, { status: 400 });
  }

  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Validation failed" },
      { status: 422 }
    );
  }

  try {
    const updated = await saveReacherAdminConfig(parsed.data);

    await recordAuditLog({
      adminId: session.user.id,
      action: "reacher.settings_update",
      targetType: "system_settings",
      targetId: "REACHER_BASE_URL",
      afterState: {
        baseUrl: updated.baseUrl,
        secretConfigured: updated.secretConfigured,
        maskedSecret: updated.maskedSecret,
        enabled: updated.enabled,
        fromEmail: updated.fromEmail,
        helloName: updated.helloName,
        creditsPerVerification: updated.creditsPerVerification,
      },
    });

    return NextResponse.json({
      success: true,
      data: updated,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Failed to update Reacher configuration" },
      { status: 400 }
    );
  }
}

export async function POST(req: NextRequest) {
  return handleSave(req);
}

export async function PUT(req: NextRequest) {
  return handleSave(req);
}
