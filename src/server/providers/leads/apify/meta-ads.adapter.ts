import { startActorRun, getActorRun, fetchDatasetItems, logApifyUsage } from "./client";
import { getApifySettings } from "./config";
import { withApifyKeyPool } from "./pool-service";
import type { RawLead } from "../types";
import { logger } from "@/server/logger";
import {
  computeMetaAdRunningDays,
  normalizeMetaAdStartDateIso,
  parseMetaAdStartDate,
} from "@/lib/meta-ads-date";

export interface MetaAdsSearchOptions {
  keyword: string;
  country: string;
  maxLeads: number;
  activeOnly?: boolean;
  userId: string;
  onProgress?: (status: string, count: number) => void;
}

export interface MetaAdDetail {
  adId?: string;
  headline?: string;
  adCopy?: string;
  ctaText?: string;
  landingUrl?: string;
  rawLandingUrl?: string;
  categories?: string[];
  startDate?: string;
  endDate?: string;
  platforms: string[];
  mediaType?: string;
  adLink?: string;
  isActive?: boolean;
}

export interface MetaAdsGroupedAdvertiser {
  pageId: string;
  pageName: string;
  adCount: number;
  sampleAdText?: string;
  ctaText?: string;
  landingUrl?: string;
  landingDomain?: string;
  headlines?: string[];
  categories?: string[];
  ctaTexts?: string[];
  rawLandingUrls?: string[];
  platforms: string[];
  firstSeenDate?: string;
  lastSeenDate?: string;
  runningDays?: number;
  adLibraryUrl: string;
  facebookPageUrl: string;
  isActive?: boolean;
  relevanceScore?: number;
  ads: MetaAdDetail[];
}

/**
 * Minimum relevance score required for local-business Meta Ads queries.
 * Body text alone never reaches this threshold.
 */
export const META_ADS_RELEVANCE_THRESHOLD = 30;

const QUERY_STOPWORDS = new Set(["in", "for", "near", "at", "by", "of", "the", "and", "or", "with", "best", "top"]);

const LOCAL_BUSINESS_SYNONYMS: Record<string, string[]> = {
  gym: ["gym", "fitness", "workout", "crossfit", "barbell", "bodybuilding", "health club", "athletic", "training"],
  fitness: ["fitness", "gym", "workout", "crossfit", "pilates", "yoga", "wellness"],
  dentist: ["dentist", "dental", "orthodont", "smile", "tooth", "teeth", "implant"],
  dental: ["dental", "dentist", "orthodont", "smile", "implant"],
  salon: ["salon", "hair", "beauty", "barber", "stylist", "manicure", "pedicure", "spa"],
  barber: ["barber", "barbershop", "haircut", "grooming", "fade", "salon"],
  restaurant: ["restaurant", "dining", "bistro", "kitchen", "eatery", "grill", "food"],
  cafe: ["cafe", "coffee", "espresso", "bakery", "roaster", "tea"],
  coffee: ["coffee", "cafe", "espresso", "roaster", "latte", "bakery"],
  bakery: ["bakery", "bake", "pastry", "cake", "bread", "patisserie"],
  clinic: ["clinic", "medical", "health", "doctor", "care", "physio", "therapy"],
  hospital: ["hospital", "medical", "clinic", "healthcare"],
  pharmacy: ["pharmacy", "chemist", "medicine", "drugstore"],
  spa: ["spa", "massage", "wellness", "facial", "aesthetic"],
  yoga: ["yoga", "pilates", "meditation", "wellness", "studio"],
  hotel: ["hotel", "resort", "inn", "hospitality", "lodging", "stay"],
  realtor: ["realtor", "real estate", "property", "properties", "realty", "homes", "apartments"],
  "real estate": ["real estate", "realtor", "realty", "property", "properties", "homes"],
  plumber: ["plumbing", "plumber", "pipe", "drain", "hvac"],
  electrician: ["electrician", "electrical", "wiring"],
  mechanic: ["mechanic", "auto", "garage", "car repair", "motors"],
  school: ["school", "academy", "tuition", "institute", "learning", "college"],
  academy: ["academy", "school", "training", "institute", "coaching"],
  coaching: ["coaching", "tutor", "academy", "prep", "training"],
  lawyer: ["lawyer", "law", "attorney", "legal"],
  accountant: ["accountant", "accounting", "tax", "cpa", "audit", "bookkeeping"],
  photography: ["photography", "photographer", "studio", "portrait", "wedding"],
  catering: ["catering", "caterer", "banquet", "events"],
  cleaning: ["cleaning", "janitorial", "maid", "housekeeping"],
  travel: ["travel", "tour", "tours", "agency", "holidays", "visa"],
  jewelry: ["jewelry", "jewellery", "jewelers", "gold", "diamond"],
  furniture: ["furniture", "sofa", "interior", "decor"],
};

const APP_INSTALL_URL_PATTERNS = [
  "play.google.com",
  "apps.apple.com",
  "itunes.apple.com",
  "app.adjust.com",
  "adjust.com",
  "app.appsflyer.com",
  "appsflyer.com",
  "onelink.me",
  "branch.io",
  "app.link",
  ".apk",
];

const APP_INSTALL_CTAS = [
  "install now",
  "install app",
  "download app",
  "get app",
  "use app",
  "play game",
  "play now",
  "open app",
];

const ENTERTAINMENT_BRANDS_AND_TERMS = [
  "dramabox",
  "reelshort",
  "shortmax",
  "kalostv",
  "goodshort",
  "flextv",
  "moboreels",
  "netshort",
  "shorttv",
  "shortverse",
  "short drama",
  "mini series",
  "miniseries",
  "watch full series",
  "watch full episode",
  "full episode",
  "all episodes",
  "binge watch",
  "binge-watch",
  "streaming app",
  "mobile game",
  "idle rpg",
  "puzzle game",
  "casino game",
  "slot machine",
];

function isExplicitEntertainmentOrAppQuery(keyword: string): boolean {
  const lower = keyword.toLowerCase();
  return /\b(app|apps|game|games|gaming|drama|dramas|movie|movies|series|stream|streaming|apk|ott|casino|slot|entertainment)\b/.test(
    lower
  );
}

function isEnglishLocalBusinessQuery(keyword: string): {
  isLocalBusiness: boolean;
  matchTerms: string[];
} {
  const trimmed = keyword.trim();
  if (!trimmed || /[^\u0000-\u007F]/.test(trimmed)) {
    return { isLocalBusiness: false, matchTerms: [] };
  }

  // Strip optional ", Country/City" suffix for business-type detection (e.g. "Gym, Bangladesh" -> "Gym")
  const primaryClause = trimmed.split(",")[0].trim().toLowerCase();
  const rawTokens = primaryClause
    .split(/[^a-z0-9]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !QUERY_STOPWORDS.has(t));

  if (rawTokens.length === 0) {
    return { isLocalBusiness: false, matchTerms: [] };
  }

  const expanded = new Set<string>(rawTokens);
  let matchedLocal = false;

  if (LOCAL_BUSINESS_SYNONYMS[primaryClause]) {
    matchedLocal = true;
    for (const syn of LOCAL_BUSINESS_SYNONYMS[primaryClause]) {
      expanded.add(syn);
    }
  }

  for (const tok of rawTokens) {
    if (LOCAL_BUSINESS_SYNONYMS[tok]) {
      matchedLocal = true;
      for (const syn of LOCAL_BUSINESS_SYNONYMS[tok]) {
        expanded.add(syn);
      }
    }
  }

  return {
    isLocalBusiness: matchedLocal,
    matchTerms: Array.from(expanded),
  };
}

function textMatchesTerm(text: string, term: string): boolean {
  if (!text || !term) return false;
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}`, "i").test(text) || text.toLowerCase().includes(term.toLowerCase());
}

function detectAppOrEntertainmentSignal(adv: MetaAdsGroupedAdvertiser): string | null {
  const urls = [
    adv.landingUrl,
    ...(adv.rawLandingUrls || []),
    ...(adv.ads || []).map((a) => a.rawLandingUrl || a.landingUrl),
  ]
    .filter(Boolean)
    .map((u) => String(u).toLowerCase());

  if (urls.some((u) => APP_INSTALL_URL_PATTERNS.some((pat) => u.includes(pat)))) {
    return "app_install_url";
  }

  const ctas = [
    adv.ctaText,
    ...(adv.ctaTexts || []),
    ...(adv.ads || []).map((a) => a.ctaText),
  ]
    .filter(Boolean)
    .map((c) => String(c).toLowerCase().trim());

  if (ctas.some((c) => APP_INSTALL_CTAS.some((pat) => c === pat || c.includes(pat)))) {
    return "app_install_cta";
  }

  const combinedText = [
    adv.pageName,
    ...(adv.categories || []),
    ...(adv.headlines || []),
    adv.landingDomain,
    adv.sampleAdText,
    ...(adv.ads || []).map((a) => a.adCopy),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  const entertainmentHit = ENTERTAINMENT_BRANDS_AND_TERMS.find((term) => combinedText.includes(term));
  if (entertainmentHit) {
    return `entertainment_signal:${entertainmentHit}`;
  }

  return null;
}

export interface MetaAdRelevanceResult {
  score: number;
  keep: boolean;
  dropReason?: string;
}

/**
 * Scores an advertiser against the search keyword using structured metadata
 * (pageName, optional category, landingDomain, optional headline) instead of body story text.
 */
export function scoreMetaAdRelevance(
  adv: MetaAdsGroupedAdvertiser,
  keyword: string
): MetaAdRelevanceResult {
  const wantsAppOrEntertainment = isExplicitEntertainmentOrAppQuery(keyword);
  const { isLocalBusiness, matchTerms } = isEnglishLocalBusinessQuery(keyword);

  // Filter obvious app-install and entertainment/short-drama ads unless explicitly searched for
  if (!wantsAppOrEntertainment) {
    const junkReason = detectAppOrEntertainmentSignal(adv);
    if (junkReason) {
      return {
        score: -100,
        keep: false,
        dropReason: junkReason,
      };
    }
  }

  const termsToCheck = matchTerms.length > 0
    ? matchTerms
    : keyword
        .split(",")[0]
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length >= 2 && !QUERY_STOPWORDS.has(t));

  const pageName = (adv.pageName || "").toLowerCase();
  const categories = (adv.categories || []).join(" ").toLowerCase();
  const domain = (adv.landingDomain || "").toLowerCase();
  const headlines = (adv.headlines || []).join(" ").toLowerCase();

  let score = 0;

  for (const term of termsToCheck) {
    if (textMatchesTerm(pageName, term)) {
      score += 50;
    }
    if (categories && textMatchesTerm(categories, term)) {
      score += 40;
    }
    if (domain && domain.includes(term.replace(/\s+/g, ""))) {
      score += 45;
    }
    if (headlines && textMatchesTerm(headlines, term)) {
      score += 35;
    }
  }

  // Non-English or non-local-business queries: keep non-junk ads without applying strict threshold
  if (!isLocalBusiness) {
    return {
      score,
      keep: true,
    };
  }

  if (score < META_ADS_RELEVANCE_THRESHOLD) {
    return {
      score,
      keep: false,
      dropReason: "below_relevance_threshold",
    };
  }

  return {
    score,
    keep: true,
  };
}

/**
 * Filters grouped Meta Ads advertisers to keep relevant businesses and drop app/entertainment junk.
 */
export function filterRelevantMetaAds(
  advertisers: MetaAdsGroupedAdvertiser[],
  keyword: string
): {
  relevant: MetaAdsGroupedAdvertiser[];
  droppedCount: number;
} {
  const relevant: MetaAdsGroupedAdvertiser[] = [];
  let droppedCount = 0;

  for (const adv of advertisers) {
    const result = scoreMetaAdRelevance(adv, keyword);
    if (result.keep) {
      relevant.push({
        ...adv,
        relevanceScore: result.score,
      });
    } else {
      droppedCount++;
      logger.debug(
        {
          pageId: adv.pageId,
          pageName: adv.pageName,
          landingDomain: adv.landingDomain,
          keyword,
          score: result.score,
          reason: result.dropReason,
        },
        "[Meta Ads] Dropped irrelevant advertiser"
      );
    }
  }

  relevant.sort((a, b) => (b.relevanceScore ?? 0) - (a.relevanceScore ?? 0) || b.adCount - a.adCount);

  return {
    relevant,
    droppedCount,
  };
}

/**
 * Builds the standard Meta Ad Library URL based on search keyword and country
 */
export function buildMetaAdsLibraryUrl(keyword: string, country: string, activeOnly: boolean = true): string {
  const status = activeOnly ? "active" : "all";
  const params = new URLSearchParams({
    active_status: status,
    ad_type: "all",
    country: (country || "US").toUpperCase(),
    q: keyword.trim(),
    search_type: "keyword_unordered",
  });
  return `https://www.facebook.com/ads/library/?${params.toString()}`;
}

/**
 * Extracts a clean domain from a landing or CTA URL.
 * Filters out social networks (Facebook, Instagram, WhatsApp, Messenger, Linktree)
 * so they are not treated as independent corporate websites.
 */
export function extractDomainFromUrl(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    const cleanUrl = url.trim();
    if (!cleanUrl) return undefined;
    const parsed = new URL(cleanUrl.startsWith("http") ? cleanUrl : `https://${cleanUrl}`);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    
    // Disallow social and link shortener domains as corporate websites
    const disallowedHosts = [
      "facebook.com",
      "instagram.com",
      "wa.me",
      "whatsapp.com",
      "m.me",
      "messenger.com",
      "bit.ly",
      "linktr.ee",
      "t.me",
      "telegram.me",
      "threads.net",
    ];

    if (disallowedHosts.some((d) => host === d || host.endsWith(`.${d}`))) {
      return undefined;
    }

    return host;
  } catch {
    return undefined;
  }
}

/**
 * Groups raw ads from Apify igolaizola/facebook-ad-library-scraper by advertiser page
 */
export function groupAdsByAdvertiser(
  ads: any[],
  searchKeyword: string,
  country: string,
  activeOnly: boolean
): MetaAdsGroupedAdvertiser[] {
  const map = new Map<string, MetaAdsGroupedAdvertiser>();

  for (const ad of ads) {
    if (!ad) continue;

    const pageId = String(
      ad.snapshot?.page_id ||
      ad.pageId ||
      ad.page_id ||
      ad.pageID ||
      ""
    ).trim();

    const pageName = String(
      ad.snapshot?.page_name ||
      ad.pageName ||
      ad.page_name ||
      ad.advertiserName ||
      ""
    ).trim();

    if (!pageId && !pageName) continue;

    const key = pageId || pageName.toLowerCase();

    // Extract headline & categories when provided by actor output
    const headline = String(
      ad.snapshot?.title ||
      ad.headline ||
      ad.title ||
      ad.snapshot?.link_description ||
      ""
    ).trim();

    const rawCategoriesInput =
      ad.snapshot?.page_categories ||
      ad.pageCategories ||
      ad.categories ||
      ad.category ||
      ad.snapshot?.page_category;
    const adCategories: string[] = Array.isArray(rawCategoriesInput)
      ? rawCategoriesInput.map((c: any) => String(c || "").trim()).filter(Boolean)
      : typeof rawCategoriesInput === "string" && rawCategoriesInput.trim()
        ? [rawCategoriesInput.trim()]
        : [];

    // Extract creative text
    const text = String(
      ad.snapshot?.body?.text ||
      ad.adCreativeBody ||
      ad.ad_creative_body ||
      ad.adText ||
      ad.caption ||
      ""
    ).trim();

    // Extract CTA
    const cta = String(
      ad.snapshot?.cta_text ||
      ad.snapshot?.caption ||
      ad.ctaType ||
      ad.cta_type ||
      ad.ctaText ||
      ""
    ).trim();

    // Extract landing / CTA URL
    const rawLanding =
      ad.snapshot?.link_url ||
      ad.linkUrl ||
      ad.link_url ||
      ad.ctaUrl ||
      ad.targetUrl;

    const rawLandingStr = typeof rawLanding === "string" ? rawLanding.trim() : undefined;
    const rawCaption = typeof ad.snapshot?.caption === "string" ? ad.snapshot.caption.trim() : undefined;
    const cleanDomain = extractDomainFromUrl(rawLandingStr) || extractDomainFromUrl(rawCaption);
    const landing = cleanDomain ? (rawLandingStr || rawCaption) : undefined;
    const rawLandingCandidates = [rawLandingStr, rawCaption].filter((v): v is string => Boolean(v));

    // Extract platforms
    const rawPlatforms: string[] = Array.isArray(ad.publisher_platform || ad.publisherPlatforms || ad.publisher_platforms || ad.platforms)
      ? (ad.publisher_platform || ad.publisherPlatforms || ad.publisher_platforms || ad.platforms)
      : [];

    const platforms = rawPlatforms.map((p) => String(p).toLowerCase());

    const rawStartDate = ad.start_date ?? ad.startDate ?? ad.adDeliveryStartTime ?? ad.creationDate;
    const startDate = normalizeMetaAdStartDateIso(rawStartDate);
    const endDate = ad.end_date || ad.endDate || ad.adDeliveryStopTime;
    const adId = String(
      ad.ad_archive_id ||
      ad.adArchiveId ||
      ad.id ||
      ad.adId ||
      ""
    ).trim();

    const mediaType = ad.snapshot?.cards
      ? "carousel"
      : (ad.snapshot?.videos && ad.snapshot.videos.length > 0)
      ? "video"
      : (ad.snapshot?.images && ad.snapshot.images.length > 0)
      ? "image"
      : "text";

    const adSnapshotUrl =
      ad.adSnapshotUrl ||
      ad.ad_snapshot_url ||
      (adId ? `https://www.facebook.com/ads/library/?id=${adId}` : undefined);

    const isAdActive = ad.isActive ?? ad.is_active ?? (endDate ? false : true);

    const adDetail: MetaAdDetail = {
      adId: adId || undefined,
      headline: headline || undefined,
      adCopy: text || undefined,
      ctaText: cta || undefined,
      landingUrl: landing || undefined,
      rawLandingUrl: rawLandingStr || undefined,
      categories: adCategories.length > 0 ? adCategories : undefined,
      startDate: startDate || undefined,
      endDate: endDate || undefined,
      platforms: Array.from(new Set(platforms)),
      mediaType,
      adLink: adSnapshotUrl || undefined,
      isActive: isAdActive,
    };

    if (!map.has(key)) {
      const fbUrl = pageId
        ? `https://www.facebook.com/${pageId}`
        : (ad.snapshot?.page_profile_uri || `https://www.facebook.com/search/top?q=${encodeURIComponent(pageName)}`);

      const adLibraryUrl = pageId
        ? `https://www.facebook.com/ads/library/?active_status=${activeOnly ? "active" : "all"}&ad_type=all&country=${country}&view_all_page_id=${pageId}&search_type=page`
        : buildMetaAdsLibraryUrl(pageName, country, activeOnly);

      const days = computeMetaAdRunningDays(startDate);

      map.set(key, {
        pageId: pageId || `meta_${Math.random().toString(36).slice(2, 9)}`,
        pageName: pageName || "Advertiser",
        adCount: 1,
        sampleAdText: text || undefined,
        ctaText: cta || undefined,
        landingUrl: landing || undefined,
        landingDomain: cleanDomain,
        headlines: headline ? [headline] : [],
        categories: Array.from(new Set(adCategories)),
        ctaTexts: cta ? [cta] : [],
        rawLandingUrls: rawLandingCandidates,
        platforms: Array.from(new Set(platforms)),
        firstSeenDate: startDate || undefined,
        lastSeenDate: startDate || undefined,
        runningDays: days,
        adLibraryUrl,
        facebookPageUrl: fbUrl,
        isActive: isAdActive,
        ads: [adDetail],
      });
    } else {
      const existing = map.get(key)!;
      existing.adCount += 1;
      existing.ads.push(adDetail);
      if (headline && existing.headlines && !existing.headlines.includes(headline)) {
        existing.headlines.push(headline);
      }
      for (const cat of adCategories) {
        if (existing.categories && !existing.categories.includes(cat)) {
          existing.categories.push(cat);
        }
      }
      if (cta && existing.ctaTexts && !existing.ctaTexts.includes(cta)) {
        existing.ctaTexts.push(cta);
      }
      for (const candidateUrl of rawLandingCandidates) {
        if (existing.rawLandingUrls && !existing.rawLandingUrls.includes(candidateUrl)) {
          existing.rawLandingUrls.push(candidateUrl);
        }
      }
      if (!existing.sampleAdText && text) {
        existing.sampleAdText = text;
      }
      if (!existing.ctaText && cta) {
        existing.ctaText = cta;
      }
      if (!existing.landingUrl && landing) {
        existing.landingUrl = landing;
        existing.landingDomain = cleanDomain;
      }
      for (const p of platforms) {
        if (!existing.platforms.includes(p)) {
          existing.platforms.push(p);
        }
      }
      const parsedStart = parseMetaAdStartDate(startDate);
      const existingFirst = parseMetaAdStartDate(existing.firstSeenDate);
      if (parsedStart && (!existingFirst || parsedStart.getTime() < existingFirst.getTime())) {
        existing.firstSeenDate = parsedStart.toISOString();
        existing.runningDays = computeMetaAdRunningDays(parsedStart);
      }
      if (isAdActive) {
        existing.isActive = true;
      }
    }
  }

  return Array.from(map.values());
}

/**
 * Searches Meta Ads Library via Apify igolaizola/facebook-ad-library-scraper,
 * with key pool routing, rental error cooldown, grouping by advertiser, and normalization.
 */
export async function searchMetaAdsApify(
  options: MetaAdsSearchOptions
): Promise<{
  allLeads: RawLead[];
  advertisers: MetaAdsGroupedAdvertiser[];
  totalAdsScraped: number;
  runId: string;
}> {
  return withApifyKeyPool("meta_ads_search", async ({ client, keyId }) => {
    const settings = await getApifySettings();
    const actorId = settings.actors.meta_ads || "igolaizola/facebook-ad-library-scraper";
    const unitPrice = settings.unitPrices.meta_ads ?? 0.0008;
    const targetLeads = Math.min(
      Math.max(options.maxLeads, 1),
      settings.limits.maxLeadsPerRun.meta_ads
    );

    const country = (options.country || "US").toUpperCase();
    const activeOnly = options.activeOnly ?? true;

    // Request 5x ads multiplier up to 2000 items cap to discover unique advertisers
    const multiplier = 5;
    const adResultsLimit = Math.min(Math.max(targetLeads * multiplier, 25), 2000);

    // Schema for igolaizola/facebook-ad-library-scraper (exact schema validated against Apify OpenAPI)
    const actorInput: Record<string, any> = {
      query: options.keyword,
      country: country,
      category: "all",
      mediaType: "all",
      sortBy: "mostRecent",
      activeStatus: activeOnly ? "active" : "all",
      advertisers: [],
      fetchDetails: false,
      maxItems: adResultsLimit,
    };

    // Server log full input parameters without tokens (clean audit trail)
    logger.info(
      {
        actorId,
        keyId,
        actorInput,
        targetLeads,
        adResultsLimit,
      },
      "[Meta Ads] Starting Apify actor run with key pool"
    );

    options.onProgress?.(`Dispatching Meta Ads scraper for "${options.keyword}" (${country})...`, 0);

    let run: { id: string; actId?: string; defaultDatasetId?: string };
    try {
      run = await startActorRun(actorId, actorInput, {
        maxTotalChargeUsd: Math.max(settings.limits.maxSpendUsd, targetLeads * unitPrice * 3),
        client,
      });
    } catch (err: any) {
      const errMsg = (err?.message || "").toLowerCase();
      const status = err?.statusCode || err?.status;
      if (
        status === 403 ||
        errMsg.includes("actor-is-not-rented") ||
        errMsg.includes("rental") ||
        errMsg.includes("not rented") ||
        errMsg.includes("rent")
      ) {
        const rentMsg = "The actor igolaizola/facebook-ad-library-scraper is not rented on this account";
        logger.error({ actorId, keyId, error: err.message }, `[Meta Ads] ${rentMsg}`);
        const rentError = new Error(rentMsg);
        (rentError as any).statusCode = 403;
        (rentError as any).isRentalError = true;
        throw rentError;
      }
      logger.error({ actorId, keyId, error: err?.message }, "[Meta Ads] Failed to dispatch actor run");
      throw err;
    }

    const runUrl = `https://console.apify.com/actors/runs/${run.id}`;
    logger.info(
      {
        actorId,
        keyId,
        runId: run.id,
        runUrl,
      },
      "[Meta Ads] Actor run started"
    );

    options.onProgress?.("Scraping ad creatives from Meta Ad Library...", 0);

    // Poll until complete with dynamic timeout scaling
    let currentRun = await getActorRun(run.id, client);
    let attempts = 0;
    const maxAttempts = Math.max(150, Math.ceil(targetLeads * 1.5));

    while (
      (currentRun.status === "READY" || currentRun.status === "RUNNING") &&
      attempts < maxAttempts
    ) {
      attempts++;
      await new Promise((r) => setTimeout(r, 4000));
      currentRun = await getActorRun(run.id, client);
      if (attempts % 5 === 0) {
        options.onProgress?.(
          `Scraping ad creatives (run status: ${currentRun.status}, attempt ${attempts})...`,
          0
        );
      }
    }

    logger.info(
      {
        actorId,
        keyId,
        runId: run.id,
        runUrl,
        runStatus: currentRun.status,
        statusMessage: currentRun.statusMessage,
        attempts,
      },
      "[Meta Ads] Polling finished"
    );

    if (currentRun.status !== "SUCCEEDED") {
      logger.error(
        {
          actorId,
          keyId,
          runId: run.id,
          runUrl,
          runStatus: currentRun.status,
          statusMessage: currentRun.statusMessage,
        },
        "[Meta Ads] Actor run did not succeed"
      );

      if (currentRun.status === "TIMED-OUT") {
        throw new Error(
          "Meta Ads scraper timed out. Try requesting fewer leads or refining your search keyword."
        );
      }

      const statusMsg = currentRun.statusMessage || "";
      if (
        statusMsg.toLowerCase().includes("rent") ||
        statusMsg.toLowerCase().includes("rental")
      ) {
        const rentMsg = "The actor igolaizola/facebook-ad-library-scraper is not rented on this account";
        const rentError = new Error(rentMsg);
        (rentError as any).statusCode = 403;
        (rentError as any).isRentalError = true;
        throw rentError;
      }

      throw new Error(
        currentRun.statusMessage || `Meta Ads actor run ended with status: ${currentRun.status}`
      );
    }

    options.onProgress?.("Processing and grouping ads by advertiser...", 0);

    const rawAds = await fetchDatasetItems<any>(currentRun.defaultDatasetId, {
      limit: adResultsLimit,
      client,
    });

    const grouped = groupAdsByAdvertiser(rawAds, options.keyword, country, activeOnly);
    const { relevant: filteredAdvertisers, droppedCount } = filterRelevantMetaAds(grouped, options.keyword);
    const slicedAdvertisers = filteredAdvertisers.slice(0, targetLeads);

    logger.info(
      {
        actorId,
        keyId,
        runId: run.id,
        runUrl,
        runStatus: currentRun.status,
        rawDatasetCount: rawAds.length,
        groupedAdvertisersCount: grouped.length,
        droppedIrrelevantCount: droppedCount,
        finalReturnedLeadsCount: slicedAdvertisers.length,
      },
      "[Meta Ads] Dataset fetched, grouped, relevance-filtered, and normalized successfully"
    );

    if (rawAds.length === 0 || slicedAdvertisers.length === 0) {
      options.onProgress?.(
        `No relevant ads found for "${options.keyword}" (${country}).`,
        0
      );
    }

    const leads: RawLead[] = slicedAdvertisers.map((adv) => ({
      sourceRef: adv.pageId,
      companyName: adv.pageName,
      website: adv.landingUrl || (adv.landingDomain ? `https://${adv.landingDomain}` : undefined),
      facebookUrl: adv.facebookPageUrl,
      country,
      businessType: "Meta Ads Advertiser",
      extra: {
        meta_page_id: adv.pageId,
        ad_count: adv.adCount,
        sample_ad_text: adv.sampleAdText ? adv.sampleAdText.slice(0, 300) : undefined,
        cta_text: adv.ctaText,
        landing_url: adv.landingUrl,
        landing_domain: adv.landingDomain,
        platforms: adv.platforms,
        first_seen_date: adv.firstSeenDate,
        running_days: adv.runningDays,
        is_active: adv.isActive,
        ad_library_url: adv.adLibraryUrl,
        search_keyword: options.keyword,
        search_country: country,
        ads: adv.ads,
        provider: "Apify · igolaizola",
        apifyKeyId: keyId,
      },
    }));

    // Log Apify usage
    const estCost = rawAds.length * unitPrice;
    const actualCost = currentRun.chargeUsd ?? currentRun.usageTotalUsd;
    await logApifyUsage({
      userId: options.userId,
      module: "meta_ads",
      actorId,
      runId: run.id,
      itemCount: rawAds.length,
      estimatedCost: estCost,
      actualCost,
    });

    options.onProgress?.(
      slicedAdvertisers.length === 0
        ? "No relevant ads found"
        : `Discovered ${slicedAdvertisers.length} unique advertisers from ${rawAds.length} ads`,
      slicedAdvertisers.length
    );

    return {
      allLeads: leads,
      advertisers: slicedAdvertisers,
      totalAdsScraped: rawAds.length,
      runId: run.id,
    };
  });
}
