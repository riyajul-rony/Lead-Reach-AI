import { describe, it, expect } from "vitest";
import {
  formatEmployeeCountBand,
  resolveCompanyMetadataFromSource,
} from "./linkedin-company";
import { groupPersonLeadsByCompany } from "@/server/providers/leads/apify/b2b-leads.adapter";

describe("Prompt 10 — LinkedIn Company Size & Industry Matching", () => {
  it("resolves Bechtel Group with ~50,000 employees and construction/engineering industry as-is without leaking a same-name small company", () => {
    const bechtelLarge = {
      full_name: "Brendan Bechtel",
      title: "CEO",
      company: "Bechtel Group",
      company_id: "162675",
      company_linkedin_url: "https://www.linkedin.com/company/bechtel-corporation",
      website: "bechtel.com",
      employees: 50000,
      industry: "Construction & Engineering",
      email: "brendan@bechtel.com",
      city: "Reston",
      state: "VA",
      country: "United States",
    };

    const bechtelSmallSoftware = {
      full_name: "Alex Smith",
      title: "Founder",
      company: "Bechtel Group",
      company_id: "99887766",
      company_linkedin_url: "https://www.linkedin.com/company/bechtel-software-llc",
      website: "bechtelsoft.io",
      employees: "11-50",
      industry: "computer software",
      email: "alex@bechtelsoft.io",
    };

    const grouped = groupPersonLeadsByCompany([bechtelSmallSoftware, bechtelLarge]);

    expect(grouped).toHaveLength(2);
    const realBechtel = grouped.find((g) => g.companyDomain === "bechtel.com");
    const smallBechtel = grouped.find((g) => g.companyDomain === "bechtelsoft.io");

    expect(realBechtel).toBeDefined();
    expect(realBechtel?.companySize).toBe("10,001+ employees");
    expect(realBechtel?.industry).toBe("Construction & Engineering");
    expect(realBechtel?.companyMetaConfidence).toBe("high");
    expect(realBechtel?.companyMetaSource).toBe("Source: LinkedIn Company");

    expect(smallBechtel).toBeDefined();
    expect(smallBechtel?.companySize).toBe("11-50");
    expect(smallBechtel?.industry).toBe("computer software");
  });

  it("never groups two same-name companies when LinkedIn ID, URL, and domain are all absent", () => {
    const grouped = groupPersonLeadsByCompany([
      {
        full_name: "Alice One",
        title: "CEO",
        company: "Bechtel Group",
        email: "alice@one.io",
      },
      {
        full_name: "Bob Two",
        title: "Founder",
        company: "Bechtel Group",
        email: "bob@two.io",
      },
    ]);

    expect(grouped).toHaveLength(2);
    expect(grouped[0].companySize).toBe("Unknown");
    expect(grouped[0].industry).toBe("Unknown");
    expect(grouped[1].companySize).toBe("Unknown");
    expect(grouped[1].industry).toBe("Unknown");
  });

  it("returns Unknown instead of guessing when confidence is low or matched by name only", () => {
    const lowConf = resolveCompanyMetadataFromSource({
      company: "Bechtel Group",
      matched_by: "name_only",
      employees: "11-50",
      industry: "computer software",
    });

    expect(lowConf.confidence).toBe("low");
    expect(lowConf.companySize).toBe("Unknown");
    expect(lowConf.industry).toBe("Unknown");

    const conflictingOrg = resolveCompanyMetadataFromSource({
      company: "Bechtel Group",
      company_linkedin_url: "https://www.linkedin.com/company/bechtel-corporation",
      employees: "11-50",
      industry: "computer software",
      organization: {
        linkedin_url: "https://www.linkedin.com/company/small-bechtel-software",
      },
    });
    expect(conflictingOrg.confidence).toBe("low");
    expect(conflictingOrg.companySize).toBe("Unknown");
    expect(conflictingOrg.industry).toBe("Unknown");
  });

  it("never force-fills companySize or industry from search filter fallbacks", () => {
    const grouped = groupPersonLeadsByCompany(
      [
        {
          full_name: "Chris Lee",
          title: "Founder",
          company: "Mystery Corp",
          company_linkedin_url: "https://linkedin.com/company/mystery-corp",
          website: "mysterycorp.io",
          email: "chris@mysterycorp.io",
        },
      ],
      {
        country: "US",
        industry: "computer software",
        companySize: "11-50",
      }
    );

    expect(grouped).toHaveLength(1);
    expect(grouped[0].companySize).toBe("Unknown");
    expect(grouped[0].industry).toBe("Unknown");
  });

  it("formats employee counts cleanly across bands", () => {
    expect(formatEmployeeCountBand(50000)).toBe("10,001+ employees");
    expect(formatEmployeeCountBand("50,000")).toBe("10,001+ employees");
    expect(formatEmployeeCountBand(250)).toBe("201-500 employees");
    expect(formatEmployeeCountBand(undefined)).toBe("Unknown");
  });
});
