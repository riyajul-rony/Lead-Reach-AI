import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@/generated/prisma/client";
import { getSessionUser } from "@/server/auth/session";
import { db, scoped } from "@/server/db";
import { validateAndNormalizeRecipients, ColumnMapping } from "@/server/email/recipient-importer";
import { normalizePersonName } from "@/lib/person-name";
import { isAssistantSupportContact, orderDecisionMakersByPrimaryPriority } from "@/lib/seniority-classifier";
import { z } from "zod";

const LEAD_VALIDATE_SELECT = {
  id: true,
  source: true,
  email: true,
  email_status: true,
  email_verification_status: true,
  company_name: true,
  phone: true,
  phone_raw: true,
  website: true,
  city: true,
  country: true,
  timezone: true,
  extra: true,
} satisfies Prisma.leadsSelect;

const validateRequestSchema = z.object({
  source: z.enum(["leads", "sheet", "csv"]),
  searchId: z.string().optional(),
  onlyWithEmail: z.boolean().optional().default(true),
  onlyEnriched: z.boolean().optional().default(false),
  onlyVerified: z.boolean().optional().default(false),
  rawRows: z.array(z.record(z.string(), z.any())).optional(),
  mapping: z
    .object({
      email: z.string(),
      first_name: z.string().optional(),
      last_name: z.string().optional(),
      full_name: z.string().optional(),
      company: z.string().optional(),
      website: z.string().optional(),
      job_title: z.string().optional(),
      phone: z.string().optional(),
      timezone: z.string().optional(),
    })
    .optional(),
});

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

  const parsed = validateRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid validation payload" },
      { status: 400 }
    );
  }

  const { source, searchId, onlyWithEmail, onlyEnriched, onlyVerified, rawRows, mapping } = parsed.data;

  // Case 1: Saved Lead Searches
  if (source === "leads") {
    if (!searchId) {
      return NextResponse.json({ error: "searchId is required for leads source" }, { status: 400 });
    }

    const whereClause: Prisma.leadsWhereInput = scoped(session.user.id, { search_id: searchId });
    if (onlyWithEmail || onlyEnriched || onlyVerified) {
      whereClause.email = { not: null };
    }

    const leads = await db.leads.findMany({
      where: whereClause,
      select: LEAD_VALIDATE_SELECT,
      take: 2000,
    });

    const filteredLeads = leads.filter((l: any) => {
      if (onlyWithEmail || onlyEnriched || onlyVerified) {
        if (typeof l.email !== "string" || l.email.trim().length === 0) return false;
      }
      if (onlyVerified) {
        return l.email_verification_status === "verified" || l.email_status === "valid";
      }
      return true;
    });

    const leadRows = filteredLeads.map((l: any) => {
      const extra = l.extra && typeof l.extra === "object" ? l.extra : {};
      const isLinkedIn = l.source === "linkedin";
      const normalizeIfLinkedIn = (val: unknown) => {
        if (typeof val !== "string") return "";
        return isLinkedIn ? normalizePersonName(val) : val;
      };

      let selectedEmail = l.email || "";
      let selectedFirstName = normalizeIfLinkedIn(extra.first_name);
      let selectedLastName = normalizeIfLinkedIn(extra.last_name);
      let selectedFullName =
        normalizeIfLinkedIn(extra.full_name) ||
        normalizeIfLinkedIn(extra.founder_name) ||
        normalizeIfLinkedIn(extra.manager_name) ||
        "";
      let selectedJobTitle = typeof extra.job_title === "string" ? extra.job_title : "";

      // Never pick an Assistant / Support lead as primary outreach contact if a non-assistant
      // decision maker with a valid email exists in the same company record.
      if (isLinkedIn && Array.isArray(extra.decision_makers) && extra.decision_makers.length > 1) {
        const currentIsAssistant = isAssistantSupportContact(
          selectedJobTitle || extra.decision_makers[0]?.title,
          typeof extra.seniority === "string" ? extra.seniority : undefined
        );
        if (currentIsAssistant) {
          const ordered = orderDecisionMakersByPrimaryPriority(extra.decision_makers as any[]);
          const preferred = ordered.find(
            (dm: any) =>
              dm &&
              typeof dm.email === "string" &&
              dm.email.trim().length > 0 &&
              !isAssistantSupportContact(dm.title, dm.seniority)
          );
          if (preferred) {
            selectedEmail = preferred.email!.trim();
            selectedFirstName = "";
            selectedLastName = "";
            selectedFullName = normalizeIfLinkedIn(preferred.name);
            selectedJobTitle = typeof preferred.title === "string" ? preferred.title : selectedJobTitle;
          }
        }
      }

      return {
        email: selectedEmail,
        first_name: selectedFirstName,
        last_name: selectedLastName,
        full_name: selectedFullName,
        job_title: selectedJobTitle,
        company: l.company_name || "",
        website: l.website || "",
        phone: l.phone || l.phone_raw || "",
        city: l.city || "",
        country: l.country || "",
        timezone: l.timezone || undefined,
        lead_id: l.id,
      };
    });

    const leadMapping: ColumnMapping = {
      email: "email",
      first_name: "first_name",
      last_name: "last_name",
      full_name: "full_name",
      company: "company",
      website: "website",
      job_title: "job_title",
      phone: "phone",
      timezone: "timezone",
    };

    const result = await validateAndNormalizeRecipients(session.user.id, leadRows, leadMapping);

    return NextResponse.json({ data: result });
  }

  // Case 2: CSV or Google Sheet
  if (!rawRows || !Array.isArray(rawRows)) {
    return NextResponse.json({ error: "rawRows array is required" }, { status: 400 });
  }

  if (!mapping || !mapping.email) {
    return NextResponse.json({ error: "A valid email column mapping is required" }, { status: 400 });
  }

  const result = await validateAndNormalizeRecipients(session.user.id, rawRows, mapping);
  return NextResponse.json({ data: result });
}
