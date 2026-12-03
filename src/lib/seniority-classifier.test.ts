import { describe, it, expect } from "vitest";
import { db } from "@/server/db";
import {
  classifyLeadSeniority,
  orderDecisionMakersByPrimaryPriority,
} from "./seniority-classifier";
import { backfillLinkedInSeniority } from "@/server/providers/leads/linkedin-seniority-backfill";
import { formatLeadRecord } from "@/server/providers/leads/formatter";

describe("Prompt 09 — LinkedIn Seniority Classifier", () => {
  it("correctly classifies required executive, VP, Chief of Staff, and excluded assistant titles", () => {
    expect(classifyLeadSeniority("Assistant to the Chairman")).toBe("Assistant / Support");
    expect(classifyLeadSeniority("assistant to chairman")).toBe("Assistant / Support");
    expect(classifyLeadSeniority("Executive Assistant to CEO")).toBe("Assistant / Support");
    expect(classifyLeadSeniority("PA to the Founder")).toBe("Assistant / Support");
    expect(classifyLeadSeniority("Personal Assistant")).toBe("Assistant / Support");

    expect(classifyLeadSeniority("Co-founder & CEO")).toBe("Founder/CXO");
    expect(classifyLeadSeniority("Founder")).toBe("Founder/CXO");
    expect(classifyLeadSeniority("Chief Executive Officer")).toBe("Founder/CXO");
    expect(classifyLeadSeniority("CTO")).toBe("Founder/CXO");
    expect(classifyLeadSeniority("Managing Partner")).toBe("Founder/CXO");

    expect(classifyLeadSeniority("Chief of Staff")).toBe("Director / Senior Leadership");
    expect(classifyLeadSeniority("VP Sales")).toBe("VP");
    expect(classifyLeadSeniority("Senior Vice President of Growth")).toBe("VP");

    // Word-boundary and exclusion priority checks
    expect(classifyLeadSeniority("Associate Director")).toBe("Entry / Associate");
    expect(classifyLeadSeniority("Marketing Intern")).toBe("Entry / Associate");
    expect(classifyLeadSeniority("Account Executive")).toBe("Entry / Associate");
    expect(classifyLeadSeniority("Senior Software Engineer")).toBe("Senior");
    expect(classifyLeadSeniority("Engineering Manager")).toBe("Manager");

    // Unknown when empty and no fallback seniority provided (never defaults to Founder/CXO)
    expect(classifyLeadSeniority("")).toBe("Unknown");
    expect(classifyLeadSeniority(null, undefined)).toBe("Unknown");
  });

  it("never falls back to Founder/CXO when an excluded title has c_suite raw seniority", () => {
    expect(classifyLeadSeniority("Executive Assistant to CEO", "c_suite")).toBe(
      "Assistant / Support"
    );
    expect(classifyLeadSeniority("Marketing Intern", "founder")).toBe("Entry / Associate");
  });

  it("demotes Assistant / Support decision makers below non-assistant contacts in the same company", () => {
    const ordered = orderDecisionMakersByPrimaryPriority([
      { name: "Suzanne Clements", title: "Assistant to Chairman", email: "suzanne@co.com" },
      { name: "Alice Founder", title: "Co-founder & CEO", email: "alice@co.com" },
      { name: "Bob Sales", title: "VP Sales", email: "bob@co.com" },
    ]);

    expect(ordered.map((d) => d.name)).toEqual([
      "Alice Founder",
      "Bob Sales",
      "Suzanne Clements",
    ]);
  });

  it("computes accurate seniority dynamically in formatLeadRecord without defaulting to Founder/CXO", () => {
    const formatted = formatLeadRecord({
      id: "li-fmt-sen-1",
      source: "linkedin",
      company_name: "Chairman Holdings",
      extra: {
        founder_name: "Suzanne Clements",
        job_title: "assistant to chairman",
        decision_makers: [
          { name: "Suzanne Clements", title: "assistant to chairman" },
        ],
      },
    });

    expect(formatted.extra?.seniority).toBe("Assistant / Support");
    expect(formatted.decision_makers[0].seniority).toBe("Assistant / Support");
  });

  it("re-classifies stored LinkedIn leads idempotently with --dry-run support", async () => {
    const userId = `user-sen-bf-${Date.now()}`;
    await db.users.create({
      data: { id: userId, email: `${userId}@test.io`, name: "Owner", role: "user", status: "active" },
    });

    const lead = await db.leads.create({
      data: {
        user_id: userId,
        dedupe_key: `sen-bf-${Date.now()}`,
        company_name: "Big Corp",
        email: "suzanne@bigcorp.com",
        source: "linkedin",
        extra: {
          founder_name: "Suzanne Clements",
          job_title: "Assistant to the Chairman",
          seniority: "Founder/CXO",
          decision_makers: [
            { name: "Suzanne Clements", title: "Assistant to the Chairman", email: "suzanne@bigcorp.com" },
            { name: "John Boss", title: "Founder", email: "john@bigcorp.com" },
          ],
        },
      },
    });

    const dryRes = await backfillLinkedInSeniority({ dryRun: true, batchSize: 10 });
    expect(dryRes.leadsUpdated).toBeGreaterThanOrEqual(1);
    const afterDry = await db.leads.findUnique({ where: { id: lead.id } });
    expect((afterDry?.extra as any)?.seniority).toBe("Founder/CXO");

    const liveRes = await backfillLinkedInSeniority({ dryRun: false, batchSize: 10 });
    expect(liveRes.leadsUpdated).toBeGreaterThanOrEqual(1);
    expect(liveRes.assistantDemotedCount).toBeGreaterThanOrEqual(1);

    const updated = await db.leads.findUnique({ where: { id: lead.id } });
    expect((updated?.extra as any)?.founder_name).toBe("John Boss");
    expect((updated?.extra as any)?.seniority).toBe("Founder/CXO");
    expect((updated?.extra as any)?.decision_makers[0].name).toBe("John Boss");
    expect((updated?.extra as any)?.decision_makers[1].seniority).toBe("Assistant / Support");
    expect(updated?.email).toBe("john@bigcorp.com");

    const secondRun = await backfillLinkedInSeniority({ dryRun: false, batchSize: 10 });
    expect(secondRun.leadsUpdated).toBe(0);
  });
});
