import { describe, it, expect } from "vitest";
import {
  mapPipelineLabsCompanySize,
  mapPipelineLabsSeniority,
  formatB2BApifyError,
  PIPELINE_LABS_SENIORITY_ENUM,
  PIPELINE_LABS_SIZE_ENUM,
  resolveIndustryAndKeywords,
} from "./b2b-leads.adapter";
import {
  cleanCompanyName,
  normalizeStateFullName,
  normalizeCountryFullName,
} from "@/lib/pipeline-labs";

describe("B2B Leads Pipeline Labs Adapter Helpers", () => {
  describe("mapPipelineLabsSeniority", () => {
    it("maps every allowed seniority enum individually", () => {
      expect(mapPipelineLabsSeniority(["owner"])).toEqual(["owner"]);
      expect(mapPipelineLabsSeniority(["c_suite"])).toEqual(["c_suite"]);
      expect(mapPipelineLabsSeniority(["vp"])).toEqual(["vp"]);
      expect(mapPipelineLabsSeniority(["director"])).toEqual(["director"]);
      expect(mapPipelineLabsSeniority(["partner"])).toEqual(["partner"]);
      expect(mapPipelineLabsSeniority(["manager"])).toEqual(["manager"]);
      expect(mapPipelineLabsSeniority(["senior"])).toEqual(["senior"]);
      expect(mapPipelineLabsSeniority(["entry"])).toEqual(["entry"]);
      expect(mapPipelineLabsSeniority(["intern"])).toEqual(["intern"]);
    });

    it("maps UI aliases safely to Pipeline Labs allowed enum values", () => {
      expect(mapPipelineLabsSeniority(["founder"])).toEqual(["owner", "c_suite"]);
      expect(mapPipelineLabsSeniority(["Founder/CXO"])).toEqual(["c_suite", "owner"]);
      expect(mapPipelineLabsSeniority(["cxo"])).toEqual(["c_suite", "owner"]);
      expect(mapPipelineLabsSeniority(["c_level"])).toEqual(["c_suite"]);
      expect(mapPipelineLabsSeniority(["head"])).toEqual(["director", "vp"]);
      expect(mapPipelineLabsSeniority(["staff"])).toEqual(["senior"]);
    });

    it("ensures mapped seniority values conform to PIPELINE_LABS_SENIORITY_ENUM", () => {
      const allSelected = ["Founder/CXO", "Owner", "VP", "Director", "Head", "Manager", "Senior", "Entry", "Intern"];
      const mapped = mapPipelineLabsSeniority(allSelected);
      expect(mapped).toBeDefined();
      mapped?.forEach((s) => {
        expect(PIPELINE_LABS_SENIORITY_ENUM).toContain(s as any);
      });
    });

    it("filters out unknown values completely", () => {
      expect(mapPipelineLabsSeniority(["random_role", "unknown_title"])).toBeUndefined();
      expect(mapPipelineLabsSeniority(["random_role", "owner"])).toEqual(["owner"]);
      expect(mapPipelineLabsSeniority([])).toBeUndefined();
      expect(mapPipelineLabsSeniority(undefined)).toBeUndefined();
    });
  });

  describe("mapPipelineLabsCompanySize", () => {
    it("maps company sizes to Pipeline Labs exact size buckets", () => {
      expect(mapPipelineLabsCompanySize("1-10")).toEqual(["1-10"]);
      expect(mapPipelineLabsCompanySize("seed")).toEqual(["1-10"]);
      expect(mapPipelineLabsCompanySize("11-50")).toEqual(["11-50"]);
      expect(mapPipelineLabsCompanySize("51-200")).toEqual(["51-200"]);
      expect(mapPipelineLabsCompanySize("201-500")).toEqual(["201-500"]);
      expect(mapPipelineLabsCompanySize("501-1000")).toEqual(["501-1000"]);
      expect(mapPipelineLabsCompanySize("1001-5000")).toEqual(["1001-5000"]);
      expect(mapPipelineLabsCompanySize("5001-10000")).toEqual(["5001-10000"]);
      expect(mapPipelineLabsCompanySize("10000+")).toEqual(["10001+"]);
      expect(mapPipelineLabsCompanySize("10001+")).toEqual(["10001+"]);
      expect(mapPipelineLabsCompanySize(undefined)).toBeUndefined();
    });

    it("ensures every mapped value conforms to PIPELINE_LABS_SIZE_ENUM", () => {
      const allOptions = ["1-10", "11-50", "51-200", "201-500", "501-1000", "1001-5000", "5001-10000", "10001+"];
      for (const opt of allOptions) {
        const mapped = mapPipelineLabsCompanySize(opt);
        expect(mapped).toBeDefined();
        mapped?.forEach((val) => {
          expect(PIPELINE_LABS_SIZE_ENUM).toContain(val as any);
        });
      }
    });
  });

  describe("resolveIndustryAndKeywords (strict 93-enum protection)", () => {
    it("matches valid Pipeline Labs industries case-insensitively and preserves exact casing", () => {
      const res = resolveIndustryAndKeywords("computer software, REAL ESTATE", ["B2B"]);
      expect(res.companyIndustryIncludes).toEqual(["Computer Software", "Real Estate"]);
      expect(res.companyKeywordIncludes).toEqual(["B2B"]);
    });

    it("routes custom invalid industry terms like Dental or SaaS into companyKeywordIncludes", () => {
      const res = resolveIndustryAndKeywords("Dental, SaaS", ["AI"]);
      expect(res.companyIndustryIncludes).toEqual([]);
      expect(res.companyKeywordIncludes).toEqual(["Dental", "SaaS", "AI"]);
    });
  });

  describe("cleanCompanyName & location normalizers", () => {
    it("cleans 'not set', empty, and double-spaced names using domain fallback", () => {
      expect(cleanCompanyName("not set", "acme-dental.com")).toBe("Acme Dental");
      expect(cleanCompanyName("", "https://www.bright_star.io/about")).toBe("Bright Star");
      expect(cleanCompanyName("  apex   digital   agency  ")).toBe("Apex Digital Agency");
      expect(cleanCompanyName("ACME TECHNOLOGIES", "acme.com")).toBe("Acme Technologies");
    });

    it("converts US state codes and lowercase names to full Title Case state names", () => {
      expect(normalizeStateFullName("TX")).toBe("Texas");
      expect(normalizeStateFullName("ca")).toBe("California");
      expect(normalizeStateFullName("FL")).toBe("Florida");
      expect(normalizeStateFullName("new york")).toBe("New York");
    });

    it("converts country codes to full country names", () => {
      expect(normalizeCountryFullName("US")).toBe("United States");
      expect(normalizeCountryFullName("GB")).toBe("United Kingdom");
      expect(normalizeCountryFullName("United States")).toBe("United States");
    });
  });

  describe("formatB2BApifyError", () => {
    it("handles rate limit and monthly usage limit errors gracefully", () => {
      expect(formatB2BApifyError(new Error("Rate limit exceeded: 429"))).toContain(
        "Apify rate limit reached"
      );
      expect(formatB2BApifyError(new Error("Monthly usage limit exceeded"))).toContain(
        "Apify monthly credit limit reached"
      );
    });
  });
});
