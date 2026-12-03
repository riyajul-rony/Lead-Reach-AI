import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { db } from "@/server/db";
import { scrapeFullCompanyProfile } from "@/server/providers/leads/enrichment";
import { resolveOfficialWebsite } from "@/server/providers/leads/google-maps";
import { persistEnrichedLead } from "@/server/providers/leads/lead-persistence";
import { assertTrialActive, isTrialExpiredError } from "@/server/billing/trial";
import { trialExpiredJsonResponse } from "@/server/billing/trial-response";

export const maxDuration = 120; // 2 minutes max

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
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

  const { id } = await params;

  // 1. Multi-tenant isolation: verify lead belongs to current user
  const lead = await db.leads.findFirst({
    where: {
      id,
      user_id: session.user.id,
    },
  });

  if (!lead) {
    return NextResponse.json({ error: "Lead not found." }, { status: 404 });
  }

  let website = lead.website;
  const companyName = lead.company_name || "Business";
  const location = lead.address || lead.city || "";

  // 2. Resolve official website if missing
  if (!website || website === "Not Available" || website === "—") {
    try {
      website = await resolveOfficialWebsite(companyName, location);
    } catch {}
  }

  if (!website || !website.startsWith("http")) {
    return NextResponse.json(
      { error: `Could not identify an active website for "${companyName}". Please provide a website URL to enrich.` },
      { status: 422 }
    );
  }

  try {
    // 3. Deep-crawl company website and subpages
    const profile = await Promise.race([
      scrapeFullCompanyProfile(website, {
        name: companyName,
        location,
        phone: lead.phone || lead.phone_raw,
        email: lead.email,
        operator: lead.extra?.founder_name,
        facebook: lead.facebook_url,
        instagram: lead.instagram_url,
        linkedin: lead.linkedin_url,
      }),
      new Promise<null>((_, reject) => setTimeout(() => reject(new Error("Crawl timeout")), 15000)),
    ]);

    if (!profile) {
      return NextResponse.json({ error: "Failed to scrape profile." }, { status: 500 });
    }

    // 4. Validate, dedupe, rank, and update lead record in database
    const updated = await persistEnrichedLead(lead, profile, {
      emailSource: "web_scrape",
      websiteFallback: website,
      markContacted: true,
    });

    return NextResponse.json({
      data: updated,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err.message || "Deep enrichment crawl failed" },
      { status: 500 }
    );
  }
}
