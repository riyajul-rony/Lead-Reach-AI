import { describe, it, expect, vi, beforeEach } from "vitest";
import { logger } from "@/server/logger";
import {
  cleanMetaAdUrl,
  hasUnresolvedTemplatePlaceholder,
} from "@/lib/meta-ads-url";
import { formatLeadRecord } from "@/server/providers/leads/formatter";
import {
  parseMetaAdStartDate,
  computeMetaAdRunningDays,
  formatMetaAdStartDate,
  resolveLeadRunningDays,
  resolveLeadStartDateRaw,
} from "@/lib/meta-ads-date";
import {
  buildMetaAdsLibraryUrl,
  extractDomainFromUrl,
  groupAdsByAdvertiser,
  scoreMetaAdRelevance,
  filterRelevantMetaAds,
  META_ADS_RELEVANCE_THRESHOLD,
} from "./meta-ads.adapter";

describe("Meta Ads Library Adapter", () => {
  it("builds valid Meta Ad Library search URLs", () => {
    const url = buildMetaAdsLibraryUrl("cosmetic dentist", "US", true);
    expect(url).toContain("https://www.facebook.com/ads/library/?");
    expect(url).toContain("active_status=active");
    expect(url).toContain("country=US");
    expect(url).toContain("q=cosmetic+dentist");

    const allUrl = buildMetaAdsLibraryUrl("realtor", "CA", false);
    expect(allUrl).toContain("active_status=all");
    expect(allUrl).toContain("country=CA");
  });

  it("extracts clean domains from CTA landing URLs and ignores social/tracking domains", () => {
    expect(extractDomainFromUrl("https://www.drsmithdental.com/special-offer?utm_source=fb")).toBe(
      "drsmithdental.com"
    );
    expect(extractDomainFromUrl("http://myboutique.shop/products")).toBe("myboutique.shop");
    // Ignores internal social domains
    expect(extractDomainFromUrl("https://www.facebook.com/drsmithpage")).toBeUndefined();
    expect(extractDomainFromUrl("https://instagram.com/p/12345")).toBeUndefined();
    expect(extractDomainFromUrl("https://bit.ly/offer")).toBeUndefined();
    expect(extractDomainFromUrl("https://wa.me/15551234567")).toBeUndefined();
    expect(extractDomainFromUrl("https://m.me/mypage")).toBeUndefined();
  });

  it("groups ads by advertiser with igolaizola snapshot schema", () => {
    const rawAds = [
      {
        ad_archive_id: "99001",
        snapshot: {
          page_id: "3001",
          page_name: "Smile Direct Dental",
          link_url: "https://smiledirect.com/offers",
          cta_text: "Learn More",
          body: { text: "Premium dental implants in Miami" },
          page_profile_uri: "https://www.facebook.com/smiledirect",
        },
        publisher_platform: ["facebook", "instagram"],
        start_date: "2026-03-01",
      },
      {
        ad_archive_id: "99002",
        snapshot: {
          page_id: "3001",
          page_name: "Smile Direct Dental",
          link_url: "https://wa.me/13055551234", // WhatsApp URL should not become corporate website
          cta_text: "Send WhatsApp Message",
          body: { text: "Contact us directly via WhatsApp" },
        },
        publisher_platform: ["facebook"],
        start_date: "2026-03-05",
      },
    ];

    const grouped = groupAdsByAdvertiser(rawAds, "dental", "US", true);
    expect(grouped.length).toBe(1);
    expect(grouped[0].pageName).toBe("Smile Direct Dental");
    expect(grouped[0].adCount).toBe(2);
    expect(grouped[0].landingDomain).toBe("smiledirect.com");
    expect(grouped[0].landingUrl).toBe("https://smiledirect.com/offers");
  });

  it("groups ads by advertiser pageId and computes counts and sample texts", () => {
    const rawAds = [
      {
        pageId: "1001",
        pageName: "Austin Dental Care",
        adCreativeBody: "Get 20% off dental implants this spring!",
        linkUrl: "https://austindentalcare.com/promo",
        publisherPlatforms: ["facebook", "instagram"],
        startDate: "2026-03-01",
      },
      {
        pageId: "1001",
        pageName: "Austin Dental Care",
        adCreativeBody: "Second ad creative for the same clinic",
        linkUrl: "https://austindentalcare.com/promo2",
        publisherPlatforms: ["facebook", "messenger"],
        startDate: "2026-03-05",
      },
      {
        pageId: "2002",
        pageName: "Downtown Fitness Gym",
        adCreativeBody: "Join now with zero enrollment fee!",
        linkUrl: "https://downtownfitness.com",
        publisherPlatforms: ["instagram"],
        startDate: "2026-03-10",
      },
    ];

    const grouped = groupAdsByAdvertiser(rawAds, "dental", "US", true);

    expect(grouped.length).toBe(2);

    const dentalAdv = grouped.find((a) => a.pageId === "1001");
    expect(dentalAdv).toBeDefined();
    expect(dentalAdv?.pageName).toBe("Austin Dental Care");
    expect(dentalAdv?.adCount).toBe(2);
    expect(dentalAdv?.sampleAdText).toBe("Get 20% off dental implants this spring!");
    expect(dentalAdv?.landingDomain).toBe("austindentalcare.com");
    expect(dentalAdv?.platforms).toContain("facebook");
    expect(dentalAdv?.platforms).toContain("instagram");
    expect(dentalAdv?.platforms).toContain("messenger");

    const gymAdv = grouped.find((a) => a.pageId === "2002");
    expect(gymAdv).toBeDefined();
    expect(gymAdv?.adCount).toBe(1);
    expect(gymAdv?.landingDomain).toBe("downtownfitness.com");
  });

  describe("Relevance scoring & local business filtering", () => {
    beforeEach(() => {
      vi.restoreAllMocks();
    });

    it("keeps only gym-related advertisers from a mixed fixture containing DramaBox short-drama and app-install ads", () => {
      const debugSpy = vi.spyOn(logger, "debug");

      const mixedGymFixture = [
        // 5 DramaBox / short-drama / app-install junk ads mentioning "gym" in story body
        {
          ad_archive_id: "db-1",
          snapshot: {
            page_id: "9001",
            page_name: "DramaBox",
            link_url: "https://play.google.com/store/apps/details?id=com.dramabox",
            cta_text: "Install Now",
            body: { text: "After he humiliated her at the gym, she became a billionaire CEO." },
            title: "Watch Full Short Drama Free",
          },
          publisher_platform: ["facebook"],
        },
        {
          ad_archive_id: "db-2",
          snapshot: {
            page_id: "9002",
            page_name: "DramaBox BD",
            caption: "play.google.com",
            cta_text: "Use App",
            body: { text: "Secret billionaire meets trainer at the gym! Watch episode 1 now." },
          },
          publisher_platform: ["facebook", "instagram"],
        },
        {
          ad_archive_id: "db-3",
          snapshot: {
            page_id: "9003",
            page_name: "ReelShort Studios",
            link_url: "https://apps.apple.com/app/id123456",
            cta_text: "Download App",
            body: { text: "Love triangle in the gym locker room — watch full series." },
          },
          publisher_platform: ["instagram"],
        },
        {
          ad_archive_id: "db-4",
          snapshot: {
            page_id: "9004",
            page_name: "ShortMax",
            link_url: "https://shortmax.tv/drama/ep1",
            cta_text: "Watch More",
            body: { text: "All episodes unlocked: Billionaire in the gym." },
          },
          publisher_platform: ["facebook"],
        },
        {
          ad_archive_id: "db-5",
          snapshot: {
            page_id: "9005",
            page_name: "FitQuest Mobile RPG",
            link_url: "https://app.adjust.com/abc123",
            cta_text: "Play Game",
            body: { text: "Build your hero inside our virtual idle RPG gym." },
          },
          publisher_platform: ["facebook"],
        },
        // Non-gym e-commerce store whose body copy merely mentions "gym"
        {
          ad_archive_id: "cloth-1",
          snapshot: {
            page_id: "9006",
            page_name: "Urban Thread Apparel",
            link_url: "https://urbanthread.bd/tshirts",
            cta_text: "Shop Now",
            title: "Cotton Comfort Tees",
            body: { text: "Wear our breathable polo to the gym, office, or weekend hangout." },
          },
          publisher_platform: ["facebook"],
        },
        // 3 legitimate gym advertisers matching page name, landing domain, or category/headline
        {
          ad_archive_id: "gym-1",
          snapshot: {
            page_id: "8001",
            page_name: "Dhaka Iron Gym",
            link_url: "https://dhakairongym.com/join",
            cta_text: "Learn More",
            body: { text: "Monthly strength & conditioning memberships in Gulshan." },
          },
          publisher_platform: ["facebook", "instagram"],
        },
        {
          ad_archive_id: "gym-2",
          snapshot: {
            page_id: "8002",
            page_name: "PowerHouse Club",
            link_url: "https://bananigym.com/trial",
            cta_text: "Sign Up",
            title: "Best Gym Membership in Banani",
            body: { text: "Book a 7-day trial pass today." },
          },
          publisher_platform: ["facebook"],
        },
        {
          ad_archive_id: "gym-3",
          snapshot: {
            page_id: "8003",
            page_name: "Elevate Strength",
            page_categories: ["Gym/Physical Fitness Center"],
            link_url: "https://elevatestrength.io",
            cta_text: "Book Now",
            body: { text: "Personal training and group classes." },
          },
          publisher_platform: ["instagram"],
        },
      ];

      const grouped = groupAdsByAdvertiser(mixedGymFixture, "Gym, Bangladesh", "BD", true);
      expect(grouped).toHaveLength(9);

      const { relevant, droppedCount } = filterRelevantMetaAds(grouped, "Gym, Bangladesh");
      expect(droppedCount).toBe(6);
      expect(relevant.map((a) => a.pageName).sort()).toEqual([
        "Dhaka Iron Gym",
        "Elevate Strength",
        "PowerHouse Club",
      ]);

      for (const adv of relevant) {
        expect(adv.relevanceScore ?? 0).toBeGreaterThanOrEqual(META_ADS_RELEVANCE_THRESHOLD);
      }

      // Debug logs emitted for every dropped advertiser with explicit reasons
      expect(debugSpy).toHaveBeenCalledTimes(6);
    });

    it("returns empty relevant list when only junk/body-only ads exist for local business query", () => {
      const grouped = groupAdsByAdvertiser(
        [
          {
            snapshot: {
              page_id: "7001",
              page_name: "DramaBox",
              link_url: "https://play.google.com/store/apps/details?id=com.dramabox",
              cta_text: "Install Now",
              body: { text: "Secret crush at the gym short drama!" },
            },
          },
        ],
        "Gym, Bangladesh",
        "BD",
        true
      );

      const { relevant, droppedCount } = filterRelevantMetaAds(grouped, "Gym, Bangladesh");
      expect(relevant).toHaveLength(0);
      expect(droppedCount).toBe(1);
    });

    it("only filters app-install/entertainment junk for non-English or non-local-business queries", () => {
      const grouped = groupAdsByAdvertiser(
        [
          {
            snapshot: {
              page_id: "6001",
              page_name: "Apon Lifestyle Studio",
              link_url: "https://aponstudio.com/eid",
              cta_text: "Shop Now",
              body: { text: "নতুন কালেকশন এখন স্টকে" },
            },
          },
          {
            snapshot: {
              page_id: "6002",
              page_name: "DramaBox",
              link_url: "https://play.google.com/store/apps/details?id=com.dramabox",
              cta_text: "Install Now",
              body: { text: "Watch short drama episodes" },
            },
          },
        ],
        "হিজাব কালেকশন",
        "BD",
        true
      );

      const { relevant, droppedCount } = filterRelevantMetaAds(grouped, "হিজাব কালেকশন");
      expect(droppedCount).toBe(1);
      expect(relevant).toHaveLength(1);
      expect(relevant[0].pageName).toBe("Apon Lifestyle Studio");

      // Non-local-business English query also avoids over-filtering normal advertisers
      const saasScore = scoreMetaAdRelevance(grouped[0], "enterprise growth");
      expect(saasScore.keep).toBe(true);
    });
  });

  describe("Meta Ads start date parsing and display helpers (Prompt 06 / B-05b)", () => {
    const fixedNow = new Date("2026-12-03T12:00:00.000Z");

    it("parses Unix seconds, Unix milliseconds, ISO strings, and rejects null, zero, 1970, and future dates", () => {
      // 1. Unix seconds (2026-11-23T12:00:00Z = 1795435200) -> 10 days ago
      const tenDaysAgoSec = Math.floor(new Date("2026-11-23T12:00:00.000Z").getTime() / 1000);
      expect(parseMetaAdStartDate(tenDaysAgoSec, fixedNow)?.toISOString()).toBe("2026-11-23T12:00:00.000Z");
      expect(parseMetaAdStartDate(String(tenDaysAgoSec), fixedNow)?.toISOString()).toBe("2026-11-23T12:00:00.000Z");
      expect(computeMetaAdRunningDays(tenDaysAgoSec, fixedNow)).toBe(10);
      expect(formatMetaAdStartDate(tenDaysAgoSec, fixedNow)).toBe("11/23/2026");

      // 2. Unix milliseconds (5 days ago)
      const fiveDaysAgoMs = new Date("2026-11-28T12:00:00.000Z").getTime();
      expect(parseMetaAdStartDate(fiveDaysAgoMs, fixedNow)?.toISOString()).toBe("2026-11-28T12:00:00.000Z");
      expect(computeMetaAdRunningDays(fiveDaysAgoMs, fixedNow)).toBe(5);
      expect(formatMetaAdStartDate(fiveDaysAgoMs, fixedNow)).toBe("11/28/2026");

      // 3. ISO date strings (same-day or past)
      expect(parseMetaAdStartDate("2026-11-03", fixedNow)?.toISOString()).toBe("2026-11-03T00:00:00.000Z");
      expect(computeMetaAdRunningDays("2026-11-03", fixedNow)).toBe(30);
      expect(formatMetaAdStartDate("2026-11-03", fixedNow)).toBe("11/3/2026");

      // 4. Null, undefined, empty, zero, 1970, invalid -> null / undefined / "Unknown" (never 1970)
      for (const bad of [null, undefined, "", "   ", 0, "0", -100, "not-a-date", "1970-01-22T00:00:00Z", 1800000]) {
        expect(parseMetaAdStartDate(bad, fixedNow)).toBeNull();
        expect(computeMetaAdRunningDays(bad, fixedNow)).toBeUndefined();
        expect(formatMetaAdStartDate(bad, fixedNow)).toBe("Unknown");
        expect(formatMetaAdStartDate(bad, fixedNow)).not.toContain("1970");
      }

      // 5. Future dates (later than today) -> treated as invalid ("Unknown")
      expect(parseMetaAdStartDate("2026-12-04T00:00:00.000Z", fixedNow)).toBeNull();
      expect(parseMetaAdStartDate("2099-01-01", fixedNow)).toBeNull();
      expect(formatMetaAdStartDate("2099-01-01", fixedNow)).toBe("Unknown");
      expect(computeMetaAdRunningDays("2099-01-01", fixedNow)).toBeUndefined();
    });

    it("handles seconds, milliseconds, ISO, null, and future dates in groupAdsByAdvertiser", () => {
      const recentSec = Math.floor((Date.now() - 7 * 86400_000) / 1000);
      const recentMs = Date.now() - 14 * 86400_000;
      const isoTenDaysAgo = new Date(Date.now() - 10 * 86400_000).toISOString().slice(0, 10);
      const futureDate = new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);

      const grouped = groupAdsByAdvertiser(
        [
          { snapshot: { page_id: "p-sec", page_name: "Sec Gym" }, start_date: recentSec },
          { snapshot: { page_id: "p-ms", page_name: "Ms Gym" }, start_date: recentMs },
          { snapshot: { page_id: "p-iso", page_name: "Iso Gym" }, start_date: isoTenDaysAgo },
          { snapshot: { page_id: "p-null", page_name: "Null Gym" }, start_date: null },
          { snapshot: { page_id: "p-zero", page_name: "Zero Gym" }, start_date: 0 },
          { snapshot: { page_id: "p-future", page_name: "Future Gym" }, start_date: futureDate },
        ],
        "gym",
        "US",
        true
      );

      const byId = new Map(grouped.map((g) => [g.pageId, g]));
      expect(byId.get("p-sec")?.runningDays).toBeGreaterThanOrEqual(6);
      expect(byId.get("p-sec")?.runningDays).toBeLessThanOrEqual(8);
      expect(byId.get("p-sec")?.firstSeenDate).not.toContain("1970");

      expect(byId.get("p-ms")?.runningDays).toBeGreaterThanOrEqual(13);
      expect(byId.get("p-ms")?.runningDays).toBeLessThanOrEqual(15);

      expect(byId.get("p-iso")?.runningDays).toBeGreaterThanOrEqual(9);
      expect(byId.get("p-iso")?.runningDays).toBeLessThanOrEqual(11);

      expect(byId.get("p-null")?.firstSeenDate).toBeUndefined();
      expect(byId.get("p-null")?.runningDays).toBeUndefined();

      expect(byId.get("p-zero")?.firstSeenDate).toBeUndefined();
      expect(byId.get("p-zero")?.runningDays).toBeUndefined();

      expect(byId.get("p-future")?.firstSeenDate).toBeUndefined();
      expect(byId.get("p-future")?.runningDays).toBeUndefined();
    });

    it("resolves existing saved leads with bad stored dates (e.g. 20768d / 1970) as Unknown without migration", () => {
      const badStoredLead = {
        company_name: "Legacy Bad Date Co",
        extra: {
          first_seen_date: "1970-01-22T00:00:00.000Z",
          running_days: 20768,
          ads: [{ startDate: 0 }],
        },
      };
      expect(formatMetaAdStartDate(resolveLeadStartDateRaw(badStoredLead), fixedNow)).toBe("Unknown");
      expect(resolveLeadRunningDays(badStoredLead, fixedNow)).toBeUndefined();

      const legacyBogusDaysOnly = {
        company_name: "Legacy Unseen Date Co",
        extra: {
          running_days: 20768,
        },
      };
      expect(resolveLeadRunningDays(legacyBogusDaysOnly, fixedNow)).toBeUndefined();

      const legacySecondsStored = {
        company_name: "Legacy Seconds Co",
        extra: {
          first_seen_date: Math.floor(new Date("2026-11-18T12:00:00.000Z").getTime() / 1000),
          running_days: 20768,
        },
      };
      expect(formatMetaAdStartDate(resolveLeadStartDateRaw(legacySecondsStored), fixedNow)).toBe("11/18/2026");
      expect(resolveLeadRunningDays(legacySecondsStored, fixedNow)).toBe(15);
    });
  });

  describe("Prompt 07 — Clean Meta Ads Website / Landing Page URLs", () => {
    it("strips {{...}} and encoded template query params and tracking params while preserving clean params", () => {
      const cleaned = cleanMetaAdUrl(
        "https://www.dhakagym.com/membership?plan=pro&utm_source=meta&utm_campaign={{campaign.name}}&ad_name=%7B%7Bad.name%7D%7D&fbclid=IwAR123"
      );

      expect(cleaned).toEqual({
        cleanUrl: "https://www.dhakagym.com/membership?plan=pro",
        domain: "dhakagym.com",
      });
      expect(hasUnresolvedTemplatePlaceholder(cleaned?.cleanUrl)).toBe(false);
    });

    it("falls back to clean path prefix before a placeholder path segment and drops mangled parts", () => {
      expect(cleanMetaAdUrl("https://dhakagym.com/promo/{{ad.name}}/step2?fbclid=1")).toEqual({
        cleanUrl: "https://dhakagym.com/promo",
        domain: "dhakagym.com",
      });
      expect(cleanMetaAdUrl("https://dhakagym.com/{{ad.name}}/join")).toEqual({
        cleanUrl: "https://dhakagym.com",
        domain: "dhakagym.com",
      });
    });

    it("returns null for invalid URLs, placeholder hosts, or disallowed social/shortener hosts", () => {
      expect(cleanMetaAdUrl("https://{{domain}}.com/join")).toBeNull();
      expect(cleanMetaAdUrl("not-a-valid-url")).toBeNull();
      expect(cleanMetaAdUrl("https://facebook.com/dhakagym?utm_source=fb")).toBeNull();
      expect(cleanMetaAdUrl("https://bit.ly/3abcxyz")).toBeNull();
      expect(cleanMetaAdUrl("javascript:alert(1)")).toBeNull();
      expect(extractDomainFromUrl("https://{{domain}}.com/join")).toBeUndefined();
    });

    it("cleans landingUrl and landingDomain inside groupAdsByAdvertiser", () => {
      const grouped = groupAdsByAdvertiser(
        [
          {
            pageId: "p-clean-1",
            pageName: "FitZone Gym Dhaka",
            isActive: true,
            snapshot: {
              title: "Best Gym in Dhaka",
              link_url:
                "https://fitzone.com.bd/offers/{{ad.name}}?utm_source=fb&utm_medium={{placement}}&fbclid=xyz",
              body: { text: "Join FitZone Gym today" },
            },
          },
          {
            pageId: "p-bad-host",
            pageName: "Broken Host Gym",
            isActive: true,
            snapshot: {
              title: "Broken Link Gym",
              link_url: "https://{{site.domain}}/offer?utm_source=meta",
              body: { text: "Fitness club" },
            },
          },
        ],
        "Gym, Bangladesh",
        "BD",
        false
      );

      expect(grouped).toHaveLength(2);
      const validAdv = grouped.find((g) => g.pageId === "p-clean-1");
      const badAdv = grouped.find((g) => g.pageId === "p-bad-host");

      expect(validAdv?.landingUrl).toBe("https://fitzone.com.bd/offers");
      expect(validAdv?.landingDomain).toBe("fitzone.com.bd");
      expect(validAdv?.ads[0]?.landingUrl).toBe("https://fitzone.com.bd/offers");
      expect(badAdv?.landingUrl).toBeUndefined();
      expect(badAdv?.landingDomain).toBeUndefined();
      expect(badAdv?.ads[0]?.landingUrl).toBeUndefined();
    });

    it("sanitizes stored Meta Ads placeholder URLs in formatLeadRecord", () => {
      const cleanedStored = formatLeadRecord({
        id: "lead-clean-1",
        source: "meta_ads",
        company_name: "Iron Pulse Gym",
        website: "https://ironpulse.com/trial?utm_campaign={{campaign.name}}&fbclid=999",
        extra: { source: "meta_ads" },
      });

      expect(cleanedStored.website).toBe("https://ironpulse.com/trial");
      expect(cleanedStored.company_website).toBe("https://ironpulse.com/trial");

      const invalidStored = formatLeadRecord({
        id: "lead-bad-1",
        source: "meta_ads",
        company_name: "Broken Placeholder Gym",
        website: "https://{{placeholder.host}}/signup",
        extra: { source: "meta_ads" },
      });

      expect(invalidStored.website).toBeUndefined();
      expect(invalidStored.company_website).toBeUndefined();
    });
  });
});
