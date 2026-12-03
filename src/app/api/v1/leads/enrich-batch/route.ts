import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { db } from "@/server/db";
import { scrapeFullCompanyProfile } from "@/server/providers/leads/enrichment";
import { resolveOfficialWebsite } from "@/server/providers/leads/google-maps";
import { persistEnrichedLead } from "@/server/providers/leads/lead-persistence";
import { assertTrialActive, isTrialExpiredError } from "@/server/billing/trial";
import { trialExpiredJsonResponse } from "@/server/billing/trial-response";

export const maxDuration = 300; // 5 minutes max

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

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { leadIds } = body;
  if (!Array.isArray(leadIds) || leadIds.length === 0) {
    return NextResponse.json({ error: "leadIds array is required" }, { status: 422 });
  }

  // 1. Fetch only leads owned by this authenticated user (limit to 50 max per batch)
  const targetIds = leadIds.slice(0, 50);
  const leadsToEnrich = await db.leads.findMany({
    where: {
      id: { in: targetIds },
      user_id: session.user.id,
    },
  });

  if (leadsToEnrich.length === 0) {
    return NextResponse.json({
      data: {
        enrichedCount: 0,
        totalProcessed: 0,
        leads: [],
      },
    });
  }

  const updatedLeads: any[] = [];
  let enrichedCount = 0;

  // 2. Concurrency Pool: Process in chunks of 3 to be gentle on VPS CPU & RAM
  const batchSize = 3;
  for (let i = 0; i < leadsToEnrich.length; i += batchSize) {
    const chunk = leadsToEnrich.slice(i, i + batchSize);

    const chunkResults = await Promise.all(
      chunk.map(async (lead: any) => {
        try {
          let website = lead.website;
          const companyName = lead.company_name || "Business";
          const location = lead.address || lead.city || "";

          // Resolve website if missing
          if (!website || website === "Not Available" || website === "—") {
            try {
              website = await resolveOfficialWebsite(companyName, location);
            } catch {}
          }

          if (!website || !website.startsWith("http")) {
            return lead;
          }

          // Deep crawl with 12s timeout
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
            new Promise<null>((_, reject) => setTimeout(() => reject(new Error("Timeout")), 12000)),
          ]);

          if (!profile) return lead;

          const updated = await persistEnrichedLead(lead, profile, {
            emailSource: "web_scrape",
            websiteFallback: website,
          });

          if (!lead.email && updated?.email) {
            enrichedCount++;
          }

          return updated || lead;
        } catch {
          return lead;
        }
      })
    );

    updatedLeads.push(...chunkResults);

    // Minor breathing interval between batches
    if (i + batchSize < leadsToEnrich.length) {
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
  }

  return NextResponse.json({
    data: {
      enrichedCount,
      totalProcessed: leadsToEnrich.length,
      leads: updatedLeads,
    },
  });
}
