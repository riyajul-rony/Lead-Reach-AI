import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  buildActorInput,
  groupPersonLeadsByCompany,
  normalizeStateCode,
  mapPipelineLabsSeniority,
  mapPipelineLabsCompanySize,
  filterOrPrioritizeByLocation,
  dedupeB2BRawItems,
  searchB2BLeadsApify,
  DEFAULT_B2B_ACTOR_ID,
} from "./b2b-leads.adapter";
import * as client from "./client";
import * as poolService from "./pool-service";

describe("b2b-leads.adapter.ts (Pipeline Labs Apollo/ZoomInfo/Lusha)", () => {
  it("defaults to pipelinelabs/lead-scraper-apollo-zoominfo-lusha", () => {
    expect(DEFAULT_B2B_ACTOR_ID).toBe("pipelinelabs/lead-scraper-apollo-zoominfo-lusha");
  });

  describe("normalizeStateCode", () => {
    it("converts 2-letter uppercase state codes and full names correctly", () => {
      expect(normalizeStateCode("CA")).toBe("CA");
      expect(normalizeStateCode("tx")).toBe("TX");
      expect(normalizeStateCode("California")).toBe("CA");
      expect(normalizeStateCode("New York")).toBe("NY");
      expect(normalizeStateCode("Atlantis")).toBeUndefined();
    });
  });

  describe("mapPipelineLabsSeniority & mapPipelineLabsCompanySize", () => {
    it("maps seniority and company size inputs to valid Pipeline Labs enums", () => {
      expect(mapPipelineLabsSeniority(["cxo", "vp"])).toEqual(["c_suite", "owner", "vp"]);
      expect(mapPipelineLabsCompanySize("11-20")).toEqual(["11-50"]);
      expect(mapPipelineLabsCompanySize("1000+")).toEqual(["1001-5000", "5001-10000", "10001+"]);
    });
  });

  describe("buildActorInput", () => {
    it("maps all search options to Pipeline Labs JSON schema with multi-tenant flags", () => {
      const input = buildActorInput({
        userId: "user-1",
        maxLeads: 50,
        jobTitles: ["CEO", "Founder"],
        seniority: ["c_suite", "vp"],
        industry: "Computer Software",
        keywords: "AI SaaS",
        country: "US",
        state: "TX",
        city: "Austin",
        companySize: "11-50",
        requireEmail: true,
        requirePhone: true,
      });

      expect(input.totalResults).toBe(50);
      expect(input.personTitleIncludes).toEqual(["CEO", "Founder"]);
      expect(input.includeTitleVariants).toBe(true);
      expect(input.seniorityIncludes).toEqual(["c_suite", "vp"]);
      expect(input.roleMatchMode).toBe("any");
      expect(input.personLocationCountryIncludes).toEqual(["United States"]);
      expect(input.personLocationStateIncludes).toEqual(["Texas"]);
      expect(input.personLocationCityIncludes).toEqual(["Austin"]);
      expect(input.companyIndustryIncludes).toEqual(["Computer Software"]);
      expect(input.companyKeywordIncludes).toEqual(["AI SaaS"]);
      expect(input.companyKeywordMode).toBe("broad");
      expect(input.companyMatchMode).toBe("all");
      expect(input.companyNameMatchMode).toBe("broad");
      expect(input.companyDomainMatchMode).toBe("strict");
      expect(input.companySizeIncludes).toEqual(["11-50"]);
      expect(input.hasEmail).toBe(true);
      expect(input.hasPhone).toBe(true);
      expect(input.dontSaveProgress).toBe(true);
      expect(input.resetProgress).toBe(false);
      expect(input.countOnly).toBe(false);
    });

    it("routes unmatched custom industry terms to companyKeywordIncludes and uses companyMatchMode=any", () => {
      const input = buildActorInput({
        userId: "user-1",
        maxLeads: 25,
        industry: "Dental",
        country: "US",
      });

      expect(input.companyIndustryIncludes).toBeUndefined();
      expect(input.companyKeywordIncludes).toEqual(["Dental"]);
      expect(input.companyKeywordMode).toBe("broad");
      expect(input.companyMatchMode).toBe("any");
    });

    it("applies sane defaults when optional filters are omitted", () => {
      const input = buildActorInput({
        userId: "user-1",
        maxLeads: 25,
      });

      expect(input.totalResults).toBe(25);
      expect(input.hasEmail).toBe(true);
      expect(input.hasPhone).toBe(false);
      expect(input.personLocationCountryIncludes).toEqual(["United States"]);
      expect(input.personTitleIncludes).toBeUndefined();
      expect(input.dontSaveProgress).toBe(true);
    });
  });

  describe("dedupeB2BRawItems & filterOrPrioritizeByLocation", () => {
    it("deduplicates by normalized linkedinUrl and email within response", () => {
      const items = [
        {
          fullName: "Jane Doe",
          email: "Jane@Acme.com",
          linkedinUrl: "https://linkedin.com/in/jane-doe/",
          companyName: "Acme",
        },
        {
          fullName: "Jane Duplicate URL",
          email: "other@acme.com",
          linkedinUrl: "https://www.linkedin.com/in/jane-doe",
          companyName: "Acme",
        },
        {
          fullName: "Jane Duplicate Email",
          email: "jane@acme.com",
          linkedinUrl: "https://linkedin.com/in/jane-2",
          companyName: "Acme",
        },
        {
          fullName: "John Smith",
          email: "john@acme.com",
          linkedinUrl: "https://linkedin.com/in/john-smith",
          companyName: "Acme",
        },
      ];

      const deduped = dedupeB2BRawItems(items);
      expect(deduped).toHaveLength(2);
      expect(deduped.map((d) => d.fullName)).toEqual(["Jane Doe", "John Smith"]);
    });

    it("prioritizes matching US states and filters out non-US records when US is requested", () => {
      const items = [
        { fullName: "John", personCountry: "United States", personState: "California", personCity: "LA" },
        { fullName: "Ravi", personCountry: "India", personState: "Maharashtra", personCity: "Mumbai" },
        { fullName: "Sarah", personCountry: "United States", personState: "Texas", personCity: "Austin" },
      ];

      const res = filterOrPrioritizeByLocation(items, { country: "United States", state: "TX" });
      expect(res.filteredOutCount).toBe(1);
      expect(res.items.length).toBe(2);
      expect(res.items[0].fullName).toBe("Sarah");
    });
  });

  describe("groupPersonLeadsByCompany", () => {
    it("groups multiple people belonging to the same company cleanly", () => {
      const rawRecords = [
        {
          firstName: "Alice",
          lastName: "Smith",
          title: "CEO",
          companyName: "not set",
          companyDomain: "acme-labs.com",
          email: "alice@acme-labs.com",
          phone: "+14155552671",
          linkedinUrl: "https://linkedin.com/in/alicesmith",
          companyLinkedinUrl: "https://linkedin.com/company/acme",
          personCity: "San Francisco",
          personState: "California",
          personCountry: "United States",
        },
        {
          fullName: "Bob Jones",
          title: "CTO",
          companyName: "Acme Labs",
          companyDomain: "acme-labs.com",
          email: "bob@acme-labs.com",
          phone: "+14155552672",
          linkedinUrl: "https://linkedin.com/in/bobjones",
        },
      ];

      const grouped = groupPersonLeadsByCompany(rawRecords);
      expect(grouped).toHaveLength(1);
      expect(grouped[0].companyName).toBe("Acme Labs");
      expect(grouped[0].decision_makers).toHaveLength(2);
    });
  });

  describe("searchB2BLeadsApify execution", () => {
    beforeEach(() => {
      vi.restoreAllMocks();
    });

    it("executes Pipeline Labs actor synchronously, cleans companyName, and stores rich fields without marking MV verified", async () => {
      vi.spyOn(poolService, "withApifyKeyPool").mockImplementation(async (_purpose: string, fn: any) => {
        return fn({
          token: "apify_api_test_token",
          client: {} as any,
          keyId: "test-key-id",
          isLegacy: true,
        });
      });

      const syncSpy = vi.spyOn(client, "runActorSyncGetDatasetItems").mockResolvedValue({
        runId: "sync-run-123",
        chargeUsd: 0.0008,
        items: [
          {
            firstName: "Paul",
            lastName: "Greene",
            fullName: "Paul Greene",
            title: "Attorney and Founder",
            seniority: "owner",
            email: "pgreene@globalsportsadvocates.com",
            emailStatus: "verified",
            phone: "+12076538303",
            linkedinUrl: "https://www.linkedin.com/in/paul-greene-6a0a3620",
            personCity: "Portland",
            personState: "Maine",
            personCountry: "United States",
            companyName: "not set",
            companyDomain: "globalsportsadvocates.com",
            companyIndustry: "Law Practice",
            companySize: "1-10",
            companyDescription: "Sports law firm",
            companyLinkedinUrl: "https://www.linkedin.com/company/global-sports-advocates",
            technologies: ["WordPress", "Google Analytics"],
            annualRevenue: "$1M - $10M",
          },
        ],
      });

      vi.spyOn(client, "logApifyUsage").mockResolvedValue();

      const result = await searchB2BLeadsApify({
        userId: "user-test",
        maxLeads: 10,
        jobTitles: ["Founder"],
      });

      expect(syncSpy).toHaveBeenCalledWith(
        DEFAULT_B2B_ACTOR_ID,
        expect.objectContaining({
          totalResults: 10,
          dontSaveProgress: true,
          resetProgress: false,
          countOnly: false,
        }),
        expect.objectContaining({
          timeoutSecs: 120,
        })
      );

      expect(result.allLeads).toHaveLength(1);
      const lead = result.allLeads[0];
      expect(lead.companyName).toBe("Globalsportsadvocates");
      expect(lead.email).toBe("pgreene@globalsportsadvocates.com");
      expect(lead.state).toBe("Maine");
      expect(lead.extra?.provider).toContain("Pipeline Labs");
      expect(lead.extra?.scraper_email_status).toBe("verified");
      expect(lead.extra?.annual_revenue).toBe("$1M - $10M");
      expect(lead.extra?.technologies).toEqual(["WordPress", "Google Analytics"]);
    });
  });
});
