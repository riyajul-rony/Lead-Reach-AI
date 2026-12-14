import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { db } from "@/server/db";
import { assertTrialActive, isTrialExpiredError } from "@/server/billing/trial";
import { trialExpiredJsonResponse } from "@/server/billing/trial-response";
import {
  getReacherSettings,
  verifyEmailsBatch,
} from "@/server/providers/leads/reacher";
import { getCurrentMonthPeriod } from "@/server/billing/usage-tracker";
import { logger } from "@/server/logger";

export const maxDuration = 300;

const verifyEmailsRequestSchema = z.object({
  leadIds: z.array(z.string().min(1)).max(200).optional(),
  searchId: z.string().min(1).optional(),
  force: z.boolean().optional().default(false),
});

const SKIPPABLE_VERIFICATION_STATUSES = new Set(["verified", "catch_all", "invalid"]);

export async function POST(req: NextRequest) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized. Please log in." }, { status: 401 });
  }

  try {
    await assertTrialActive(session.user.id);
  } catch (err) {
    if (isTrialExpiredError(err)) {
      return trialExpiredJsonResponse(err);
    }
    throw err;
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = verifyEmailsRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid verification request." },
      { status: 422 }
    );
  }

  const { leadIds, searchId, force } = parsed.data;
  if ((!leadIds || leadIds.length === 0) && !searchId) {
    return NextResponse.json(
      { error: "Provide leadIds or searchId to verify emails." },
      { status: 422 }
    );
  }

  const reacherSettings = await getReacherSettings();
  if (!reacherSettings.enabled) {
    return NextResponse.json(
      { error: "Email verification is disabled by your administrator." },
      { status: 403 }
    );
  }

  const whereClause: Record<string, any> = {
    user_id: session.user.id,
  };
  if (leadIds && leadIds.length > 0) {
    whereClause.id = { in: leadIds.slice(0, 200) };
  } else if (searchId) {
    whereClause.search_id = searchId;
  }

  const leads = await db.leads.findMany({
    where: whereClause,
    select: {
      id: true,
      email: true,
      email_status: true,
      email_verification_status: true,
      email_verification_provider: true,
      email_verified_at: true,
    },
    take: 200,
  });

  if (leads.length === 0) {
    return NextResponse.json({
      data: {
        processedCount: 0,
        skippedAlreadyVerified: 0,
        skippedNoEmail: 0,
        port25Warning: false,
        summary: { verified: 0, catch_all: 0, invalid: 0, unknown: 0 },
        leads: [],
      },
    });
  }

  let skippedNoEmail = 0;
  let skippedAlreadyVerified = 0;
  const leadsToVerify: Array<{ id: string; email: string }> = [];

  for (const lead of leads) {
    const cleanEmail = typeof lead.email === "string" ? lead.email.trim().toLowerCase() : "";
    if (!cleanEmail || !cleanEmail.includes("@")) {
      skippedNoEmail++;
      continue;
    }

    const alreadyVerifiedByReacher =
      lead.email_verification_provider === "reacher" &&
      Boolean(lead.email_verification_status) &&
      SKIPPABLE_VERIFICATION_STATUSES.has(String(lead.email_verification_status));

    if (!force && alreadyVerifiedByReacher) {
      skippedAlreadyVerified++;
      continue;
    }

    leadsToVerify.push({ id: lead.id, email: cleanEmail });
  }

  if (leadsToVerify.length === 0) {
    const existingSummary = { verified: 0, catch_all: 0, invalid: 0, unknown: 0 };
    for (const l of leads) {
      if (l.email_verification_status === "verified") existingSummary.verified++;
      else if (l.email_verification_status === "catch_all") existingSummary.catch_all++;
      else if (l.email_verification_status === "invalid") existingSummary.invalid++;
      else if (l.email) existingSummary.unknown++;
    }

    return NextResponse.json({
      data: {
        processedCount: 0,
        skippedAlreadyVerified,
        skippedNoEmail,
        port25Warning: false,
        summary: existingSummary,
        leads: [],
      },
    });
  }

  let batchOutcome: Awaited<ReturnType<typeof verifyEmailsBatch>>;
  try {
    batchOutcome = await verifyEmailsBatch(
      leadsToVerify.map((l) => l.email),
      {
        baseUrl: reacherSettings.baseUrl,
        apiSecret: reacherSettings.apiSecret,
        fromEmail: reacherSettings.fromEmail,
        helloName: reacherSettings.helloName,
        concurrency: 2,
        timeoutMs: 20000,
      }
    );
  } catch (err: any) {
    const message = err?.message || "Reacher email verification service is unavailable.";
    logger.warn({ err: message, userId: session.user.id }, "[Verify Emails] Reacher batch failed");
    return NextResponse.json({ error: message }, { status: 502 });
  }

  const now = new Date();
  const summary = { verified: 0, catch_all: 0, invalid: 0, unknown: 0 };
  const updatedLeads: Array<{
    id: string;
    email: string;
    email_status: string;
    email_verification_status: string;
    email_verification_provider: string;
    email_verified_at: string;
  }> = [];

  for (const item of leadsToVerify) {
    const reacherRes = batchOutcome.results.get(item.email);
    if (!reacherRes) continue;

    try {
      await db.leads.update({
        where: { id: item.id },
        data: {
          email_status: reacherRes.dbEmailStatus,
          email_verification_status: reacherRes.verificationStatus,
          email_verification_provider: "reacher",
          email_verified_at: now,
        },
      });

      summary[reacherRes.verificationStatus]++;
      updatedLeads.push({
        id: item.id,
        email: item.email,
        email_status: reacherRes.dbEmailStatus,
        email_verification_status: reacherRes.verificationStatus,
        email_verification_provider: "reacher",
        email_verified_at: now.toISOString(),
      });
    } catch (err: any) {
      logger.warn(
        { err: err?.message, leadId: item.id },
        "[Verify Emails] Failed to persist Reacher verification result"
      );
    }
  }

  if (updatedLeads.length > 0 && reacherSettings.creditsPerVerification > 0) {
    const period = getCurrentMonthPeriod();
    const qty = updatedLeads.length * reacherSettings.creditsPerVerification;
    await db.usage_counters
      .upsert({
        where: {
          user_id_resource_period: {
            user_id: session.user.id,
            resource: "email_verifications",
            period,
          },
        },
        create: {
          user_id: session.user.id,
          resource: "email_verifications",
          period,
          quantity: qty,
        },
        update: {
          quantity: { increment: qty },
        },
      })
      .catch(() => {});
  }

  return NextResponse.json({
    data: {
      processedCount: updatedLeads.length,
      skippedAlreadyVerified,
      skippedNoEmail,
      port25Warning: batchOutcome.port25Warning,
      summary,
      leads: updatedLeads,
    },
  });
}
