import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import {
  deleteEmailAccount,
  deriveImapFromSmtp,
  getDecryptedAccountCredentials,
  recordEmailAccountImapCheck,
  sanitizeAccount,
  updateEmailAccount,
  testSmtpConnection,
  testImapConnection,
} from "@/server/email/account-service";
import { db } from "@/server/db";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const account = await db.email_accounts.findFirst({
    where: { id, user_id: session.user.id },
  });

  if (!account) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }

  return NextResponse.json({
    data: sanitizeAccount(account),
  });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (body?.provider === "gmail_api") {
    return NextResponse.json(
      { error: "Google OAuth mailbox connections are disabled. Connect using an App Password over SMTP and IMAP." },
      { status: 400 }
    );
  }

  try {
    let validatedImapCheck: { ok: boolean; error?: string; checkedAt: Date } | undefined;
    if (body?.validate_before_save) {
      const existing = await getDecryptedAccountCredentials(id);
      if (!existing || existing.user_id !== session.user.id) {
        return NextResponse.json({ error: "Account not found" }, { status: 404 });
      }
      const smtpHost = (body.smtp_host ?? existing.smtp_host ?? "").trim();
      const smtpPort = Number(body.smtp_port ?? existing.smtp_port ?? 587);
      const smtpSecurity = body.smtp_security ?? existing.smtp_security ?? "tls";
      const smtpUsername = (body.smtp_username ?? existing.smtp_username ?? existing.from_email ?? "").trim();
      const smtpPassword = body.smtp_password ?? existing.smtp_password ?? "";

      const derivedImap = smtpHost ? deriveImapFromSmtp(smtpHost) : { host: "", port: 993, security: "ssl" as const };
      const imapHost = (body.imap_host ?? existing.imap_host ?? derivedImap.host).trim();
      const imapPort = Number(body.imap_port ?? existing.imap_port ?? derivedImap.port);
      const imapSecurity = body.imap_security ?? existing.imap_security ?? derivedImap.security;
      const imapUsername = (body.imap_username ?? existing.imap_username ?? smtpUsername).trim();
      const imapPassword = body.imap_password ?? body.smtp_password ?? existing.imap_password ?? smtpPassword;

      const checkedAt = new Date();
      const [smtpCheck, imapCheck] = await Promise.all([
        testSmtpConnection({
          host: smtpHost,
          port: smtpPort,
          security: smtpSecurity,
          username: smtpUsername,
          password: smtpPassword,
        }),
        testImapConnection({
          host: imapHost,
          port: imapPort,
          security: imapSecurity,
          username: imapUsername,
          password: imapPassword,
        }),
      ]);

      if (!smtpCheck.ok) {
        if (!imapCheck.ok) {
          await recordEmailAccountImapCheck(session.user.id, id, {
            ok: false,
            error: imapCheck.error,
            checkedAt,
          }).catch(() => null);
        }
        return NextResponse.json(
          {
            error: `SMTP Check Failed: ${smtpCheck.error}`,
            data: { smtp: smtpCheck, imap: imapCheck },
          },
          { status: 400 }
        );
      }
      if (!imapCheck.ok) {
        await recordEmailAccountImapCheck(session.user.id, id, {
          ok: false,
          error: imapCheck.error,
          checkedAt,
        }).catch(() => null);
        return NextResponse.json(
          {
            error: `IMAP Check Failed: ${imapCheck.error}`,
            data: { smtp: smtpCheck, imap: imapCheck },
          },
          { status: 400 }
        );
      }

      validatedImapCheck = { ok: true, checkedAt };
    }

    const updated = await updateEmailAccount(session.user.id, id, {
      ...body,
      ...(validatedImapCheck ? { imap_check_result: validatedImapCheck } : {}),
    });
    return NextResponse.json({ data: updated });
  } catch (err: any) {
    const rawMsg = String(err?.message || "");
    const isPrismaErr =
      Boolean(err?.code && String(err.code).startsWith("P")) ||
      String(err?.name || "").includes("Prisma") ||
      rawMsg.toLowerCase().includes("prisma");
    return NextResponse.json(
      {
        error: isPrismaErr
          ? "Could not update email account. Please verify your settings."
          : rawMsg || "Failed to update account",
      },
      { status: 400 }
    );
  }
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    await deleteEmailAccount(session.user.id, id);
    return NextResponse.json({ success: true, message: "Account removed successfully" });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Failed to delete account" }, { status: 500 });
  }
}

/**
 * Live test an existing saved account by ID without frontend needing passwords.
 * If account uses Gmail API, verifies OAuth token refresh validity.
 */
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const acc = await getDecryptedAccountCredentials(id);
  if (!acc || acc.user_id !== session.user.id) {
    return NextResponse.json({ error: "Account not found" }, { status: 404 });
  }

  if (acc.provider === "gmail_api") {
    return NextResponse.json({
      data: {
        smtp: { ok: false, error: "Reconnect with App Password" },
        imap: { ok: false, error: "Reconnect with App Password" },
        allOk: false,
      },
    });
  }

  const smtpResult = await testSmtpConnection({
    host: acc.smtp_host || "",
    port: acc.smtp_port || 587,
    security: (acc.smtp_security as any) || "tls",
    username: acc.smtp_username || "",
    password: acc.smtp_password,
  });

  const imapResult = await testImapConnection({
    host: acc.imap_host || "",
    port: acc.imap_port || 993,
    security: (acc.imap_security as any) || "ssl",
    username: acc.imap_username || acc.smtp_username || "",
    password: acc.imap_password || acc.smtp_password,
  });

  const updatedAccount = await recordEmailAccountImapCheck(session.user.id, id, {
    ok: imapResult.ok,
    error: imapResult.error,
    checkedAt: new Date(),
  }).catch(() => null);

  return NextResponse.json({
    data: {
      smtp: smtpResult,
      imap: imapResult,
      allOk: smtpResult.ok && imapResult.ok,
      account: updatedAccount,
    },
  });
}
