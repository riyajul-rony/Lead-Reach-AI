import { describe, it, expect } from "vitest";
import { db } from "@/server/db";
import { extractPersonFirstName, normalizePersonName } from "./person-name";
import { createOutreachCampaign } from "@/server/email/campaign-service";
import { backfillLinkedInPersonNames } from "@/server/providers/leads/linkedin-name-backfill";
import { formatLeadRecord } from "@/server/providers/leads/formatter";

describe("Prompt 08 — LinkedIn Proper Case Name Normalization", () => {
  it("normalizes 12+ real-world name patterns while keeping mixed-case untouched", () => {
    // 1. All-lowercase standard name
    expect(normalizePersonName("suzanne clements")).toBe("Suzanne Clements");
    // 2. All-uppercase standard name
    expect(normalizePersonName("SUZANNE CLEMENTS")).toBe("Suzanne Clements");
    // 3. McDonald (Mc rule applied)
    expect(normalizePersonName("john mcdonald")).toBe("John McDonald");
    expect(normalizePersonName("SARAH MCNEIL")).toBe("Sarah McNeil");
    // 4. No Mac rule (Mack / Macon must stay Mack / Macon)
    expect(normalizePersonName("paul mack")).toBe("Paul Mack");
    expect(normalizePersonName("lisa macon")).toBe("Lisa Macon");
    // 5. O'Neil and D'Angelo (apostrophes)
    expect(normalizePersonName("patrick o'neil")).toBe("Patrick O'Neil");
    expect(normalizePersonName("MARIA D'ANGELO")).toBe("Maria D'Angelo");
    // 6. Hyphenated first/last names
    expect(normalizePersonName("anne-marie dupont")).toBe("Anne-Marie Dupont");
    expect(normalizePersonName("JEAN-LUC PICARD")).toBe("Jean-Luc Picard");
    // 7. Mid-name particles (de, la, van, bin, al-)
    expect(normalizePersonName("ludwig van beethoven")).toBe("Ludwig van Beethoven");
    expect(normalizePersonName("maria de la cruz")).toBe("Maria de la Cruz");
    expect(normalizePersonName("ahmad bin ali")).toBe("Ahmad bin Ali");
    expect(normalizePersonName("tariq al-mansoor")).toBe("Tariq al-Mansoor");
    // 8. Leading particles always capitalized
    expect(normalizePersonName("van der berg")).toBe("Van der Berg");
    expect(normalizePersonName("al-mansoor")).toBe("Al-Mansoor");
    // 9. Initials (with and without spaces)
    expect(normalizePersonName("j.r. smith")).toBe("J.R. Smith");
    expect(normalizePersonName("j. r. smith")).toBe("J. R. Smith");
    expect(normalizePersonName("a b smith")).toBe("A B Smith");
    // 10. Mixed-case names left strictly unchanged
    expect(normalizePersonName("McDonald")).toBe("McDonald");
    expect(normalizePersonName("Danny DeVito")).toBe("Danny DeVito");
    expect(normalizePersonName("suzanne Clements")).toBe("suzanne Clements");
    expect(normalizePersonName("Leonardo DiCaprio")).toBe("Leonardo DiCaprio");
    // 11. Final-word short surname not confused with particles
    expect(normalizePersonName("minh le")).toBe("Minh Le");
    // 12. Extra whitespace & accents
    expect(normalizePersonName("  josé   garcía  ")).toBe("José García");
  });

  it("extracts normalized first names for merge tags", () => {
    expect(extractPersonFirstName("suzanne clements")).toBe("Suzanne");
    expect(extractPersonFirstName("ANN-MARIE O'NEIL")).toBe("Ann-Marie");
    expect(extractPersonFirstName("j.r. smith")).toBe("J.R.");
    expect(extractPersonFirstName("")).toBe("");
  });

  it("normalizes LinkedIn names on formatLeadRecord display", () => {
    const formatted = formatLeadRecord({
      id: "lead-fmt-1",
      source: "linkedin",
      company_name: "Acme Ltd",
      extra: {
        source: "linkedin",
        founder_name: "suzanne clements",
        decision_makers: [
          { name: "suzanne clements", title: "CEO" },
          { name: "PATRICK O'NEIL", title: "CTO" },
        ],
      },
    });

    expect(formatted.founder_name).toBe("Suzanne Clements");
    expect(formatted.decision_makers[0].name).toBe("Suzanne Clements");
    expect(formatted.decision_makers[1].name).toBe("Patrick O'Neil");
  });

  it("normalizes LinkedIn recipient names & first_name merge vars when creating campaigns", async () => {
    const userId = `user-camp-name-${Date.now()}`;
    await db.users.create({
      data: { id: userId, email: `${userId}@test.io`, name: "Owner", role: "user", status: "active" },
    });
    const acc = await db.email_accounts.create({
      data: {
        user_id: userId,
        label: "Sender",
        from_name: "Sender",
        from_email: `sender-${Date.now()}@test.io`,
        provider: "smtp",
        status: "active",
      },
    });
    const lead = await db.leads.create({
      data: {
        user_id: userId,
        dedupe_key: `dk-camp-${Date.now()}`,
        company_name: "Clements Co",
        email: "suzanne@clements.com",
        source: "linkedin",
        extra: { founder_name: "suzanne clements" },
      },
    });

    const created = await createOutreachCampaign(userId, {
      name: "LinkedIn Case Campaign",
      mode: "custom",
      senderAccountIds: [acc.id],
      recipientSource: "leads",
      recipients: [
        {
          lead_id: lead.id,
          email: "suzanne@clements.com",
          name: "suzanne clements",
          company: "Clements Co",
          vars: { first_name: "suzanne" },
        },
      ],
      subjectTemplate: "Hi {{first_name}}",
      bodyTemplate: "Hello {{first_name}}, quick note.",
      timezone: "America/New_York",
    });

    const rec = await db.campaign_recipients.findFirst({
      where: { campaign_id: created.campaign.id, lead_id: lead.id },
    });
    expect(rec?.name).toBe("Suzanne Clements");
    expect((rec?.vars as any)?.first_name).toBe("Suzanne");
  });

  it("backfills LinkedIn leads & queued linked recipients idempotently and skips sent or unlinked rows", async () => {
    const userId = `user-bf-${Date.now()}`;
    await db.users.create({
      data: { id: userId, email: `${userId}@test.io`, name: "Backfill Owner", role: "user", status: "active" },
    });

    const liLead = await db.leads.create({
      data: {
        user_id: userId,
        dedupe_key: `bf-li-${Date.now()}`,
        company_name: "Target Co",
        email: "s.clements@target.io",
        source: "linkedin",
        extra: {
          founder_name: "suzanne clements",
          first_name: "suzanne",
          last_name: "clements",
          decision_makers: [{ name: "patrick o'neil", title: "CTO" }],
        },
      },
    });

    const gmapsLead = await db.leads.create({
      data: {
        user_id: userId,
        dedupe_key: `bf-gm-${Date.now()}`,
        company_name: "Local Shop",
        email: "owner@local.io",
        source: "google_maps",
        extra: { founder_name: "lowercase local" },
      },
    });

    const camp = await db.outreach_campaigns.create({
      data: {
        user_id: userId,
        name: "Backfill Campaign",
        mode: "custom",
        status: "running",
        recipient_source: "leads",
      },
    });

    const queuedLiRec = await db.campaign_recipients.create({
      data: {
        user_id: userId,
        campaign_id: camp.id,
        lead_id: liLead.id,
        email: "queued@target.io",
        name: "suzanne clements",
        vars: { first_name: "suzanne" },
        status: "queued",
        sent_at: null,
        last_sent_at: null,
        thread_message_id: null,
        current_step: 0,
        unsubscribe_token: `tok-q-${Date.now()}`,
      },
    });

    const sentLiRec = await db.campaign_recipients.create({
      data: {
        user_id: userId,
        campaign_id: camp.id,
        lead_id: liLead.id,
        email: "sent@target.io",
        name: "already sent",
        vars: { first_name: "already" },
        status: "sent",
        sent_at: new Date(),
        current_step: 0,
        unsubscribe_token: `tok-s-${Date.now()}`,
      },
    });

    const unlinkedRec = await db.campaign_recipients.create({
      data: {
        user_id: userId,
        campaign_id: camp.id,
        lead_id: null,
        email: "csv@target.io",
        name: "csv lowercase",
        vars: { first_name: "csv" },
        status: "queued",
        sent_at: null,
        current_step: 0,
        unsubscribe_token: `tok-u-${Date.now()}`,
      },
    });

    // Dry run reports updates without mutating DB
    const drySummary = await backfillLinkedInPersonNames({ dryRun: true, batchSize: 10 });
    expect(drySummary.leadsUpdated).toBeGreaterThanOrEqual(1);
    expect(drySummary.recipientsUpdated).toBeGreaterThanOrEqual(1);

    const afterDryLead = await db.leads.findUnique({ where: { id: liLead.id } });
    expect((afterDryLead?.extra as any)?.founder_name).toBe("suzanne clements");

    // Live run updates only LinkedIn leads & queued LinkedIn-linked recipients
    const liveSummary = await backfillLinkedInPersonNames({ dryRun: false, batchSize: 10 });
    expect(liveSummary.leadsUpdated).toBeGreaterThanOrEqual(1);
    expect(liveSummary.recipientsUpdated).toBeGreaterThanOrEqual(1);

    const updatedLead = await db.leads.findUnique({ where: { id: liLead.id } });
    expect((updatedLead?.extra as any)?.founder_name).toBe("Suzanne Clements");
    expect((updatedLead?.extra as any)?.first_name).toBe("Suzanne");
    expect((updatedLead?.extra as any)?.decision_makers[0].name).toBe("Patrick O'Neil");

    const untouchedGmaps = await db.leads.findUnique({ where: { id: gmapsLead.id } });
    expect((untouchedGmaps?.extra as any)?.founder_name).toBe("lowercase local");

    const updatedQueued = await db.campaign_recipients.findUnique({ where: { id: queuedLiRec.id } });
    expect(updatedQueued?.name).toBe("Suzanne Clements");
    expect((updatedQueued?.vars as any)?.first_name).toBe("Suzanne");

    const untouchedSent = await db.campaign_recipients.findUnique({ where: { id: sentLiRec.id } });
    expect(untouchedSent?.name).toBe("already sent");

    const untouchedUnlinked = await db.campaign_recipients.findUnique({ where: { id: unlinkedRec.id } });
    expect(untouchedUnlinked?.name).toBe("csv lowercase");

    // Second run is strictly idempotent
    const secondRun = await backfillLinkedInPersonNames({ dryRun: false, batchSize: 10 });
    expect(secondRun.leadsUpdated).toBe(0);
    expect(secondRun.recipientsUpdated).toBe(0);
  });
});
