import { db } from "@/server/db";
import { computeLeadDedupeKey, normalizeCompanyName, normalizeIdentifier } from "./dedupe";
import {
  cleanExtractedEmail,
  extractDomainHostname,
  formatSocialUrl,
  normalizeAndRankLeadEmails,
  type ComprehensiveLeadRecord,
} from "./enrichment";

function isValidWebsiteValue(url?: string | null): url is string {
  if (!url || typeof url !== "string") return false;
  const trimmed = url.trim();
  return (
    trimmed.length > 0 &&
    trimmed !== "Not Available" &&
    trimmed !== "—" &&
    trimmed !== "business.com"
  );
}

/**
 * Finds an existing lead record owned by `userId` matching the scraped item.
 */
export async function findUserLeadForScrapeItem(
  userId: string,
  item: {
    id?: string;
    leadId?: string;
    search_id?: string;
    company_name?: string;
    name?: string;
    website?: string;
    company_website?: string;
    phone?: string;
    company_phones?: string[];
    company_location?: string;
    location?: string;
    city?: string;
    address?: string;
  },
  fallbackSearchId?: string | null
): Promise<any | null> {
  const leadId = item.id || item.leadId;
  if (leadId) {
    const byId = await db.leads.findFirst({
      where: { id: leadId, user_id: userId },
    });
    if (byId) return byId;
  }

  const companyName = item.company_name || item.name || "";
  const rawWebsite = isValidWebsiteValue(item.company_website)
    ? item.company_website
    : isValidWebsiteValue(item.website)
      ? item.website
      : undefined;
  const rawPhone = item.company_phones?.[0] || item.phone;
  const rawAddress = item.company_location || item.address || item.location || item.city;

  const dedupeKey = companyName
    ? computeLeadDedupeKey(userId, companyName, {
        website: rawWebsite,
        phone: rawPhone,
        address: rawAddress,
      })
    : null;

  const searchId = item.search_id || fallbackSearchId || undefined;
  if (searchId) {
    const candidates = await db.leads.findMany({
      where: { user_id: userId, search_id: searchId },
      take: 500,
    });
    if (dedupeKey) {
      const exactDedupe = candidates.find((l: any) => l.dedupe_key === dedupeKey);
      if (exactDedupe) return exactDedupe;
    }

    const normCompany = normalizeCompanyName(companyName);
    const normSite = rawWebsite ? normalizeIdentifier({ website: rawWebsite }) : "";
    const matchedInSearch = candidates.find((l: any) => {
      const candCompany = normalizeCompanyName(l.company_name || "");
      const candSite = l.website ? normalizeIdentifier({ website: l.website }) : "";
      if (normSite && candSite && candSite === normSite) {
        return !normCompany || candCompany === normCompany;
      }
      return Boolean(normCompany && candCompany === normCompany);
    });
    if (matchedInSearch) return matchedInSearch;
  }

  if (dedupeKey) {
    const byDedupe = await db.leads.findFirst({
      where: { user_id: userId, dedupe_key: dedupeKey },
    });
    if (byDedupe) return byDedupe;
  }

  // Fallback: check most recent user leads by normalized company name + website host
  if (companyName) {
    const recentLeads = await db.leads.findMany({
      where: { user_id: userId },
      orderBy: { collected_at: "desc" },
      take: 250,
    });
    const normCompany = normalizeCompanyName(companyName);
    const itemHost = extractDomainHostname(rawWebsite);
    const matched = recentLeads.find((l: any) => {
      if (normalizeCompanyName(l.company_name || "") !== normCompany) return false;
      if (itemHost) {
        const candHost = extractDomainHostname(l.website);
        return !candHost || candHost === itemHost;
      }
      return true;
    });
    if (matched) return matched;
  }

  return null;
}

/**
 * Recomputes enriched_count for a search run from stored leads with non-null emails.
 */
export async function reconcileSearchEnrichedCount(userId: string, searchId?: string | null): Promise<void> {
  if (!searchId) return;
  try {
    const enrichedCount = await db.leads.count({
      where: { user_id: userId, search_id: searchId, email: { not: null } },
    });
    await db.lead_searches.update({
      where: { id: searchId },
      data: { enriched_count: enrichedCount },
    });
  } catch {
    // Non-fatal counter reconciliation
  }
}

/**
 * Validates, deduplicates, ranks, and persists scraped contacts/emails onto a `leads` record.
 */
export async function persistEnrichedLead(
  lead: any,
  profile: ComprehensiveLeadRecord,
  options: {
    emailSource?: string;
    websiteFallback?: string;
    markContacted?: boolean;
  } = {}
): Promise<any> {
  const emailSource = options.emailSource || "web_scrape";
  const resolvedWebsite = isValidWebsiteValue(profile.company_website)
    ? profile.company_website
    : isValidWebsiteValue(options.websiteFallback)
      ? options.websiteFallback
      : isValidWebsiteValue(lead.website)
        ? lead.website
        : null;

  const extra = lead.extra && typeof lead.extra === "object" ? lead.extra : {};
  const existingProfile = extra.profile && typeof extra.profile === "object" ? extra.profile : {};

  const existingEmails: Array<string | null | undefined> = [
    lead.email,
    ...(Array.isArray(lead.additional_emails) ? lead.additional_emails : []),
    extra.company_email,
    ...(Array.isArray(extra.company_emails) ? extra.company_emails : []),
    ...(Array.isArray(existingProfile.company_emails) ? existingProfile.company_emails : []),
    extra.founder_email,
    extra.manager_email,
  ];

  const scrapedEmails: Array<string | null | undefined> = [
    ...(profile.founder_emails || []),
    ...(profile.company_emails || []),
    ...(profile.manager_emails || []),
  ];

  const ranked = normalizeAndRankLeadEmails({
    founderEmails: [
      ...(profile.founder_emails || []),
      ...(Array.isArray(existingProfile.founder_emails) ? existingProfile.founder_emails : []),
      extra.founder_email,
    ],
    companyEmails: [
      ...(profile.company_emails || []),
      ...existingEmails,
    ],
    managerEmails: [
      ...(profile.manager_emails || []),
      ...(Array.isArray(existingProfile.manager_emails) ? existingProfile.manager_emails : []),
      extra.manager_email,
    ],
    emails: [...scrapedEmails, ...existingEmails],
    website: resolvedWebsite,
  });

  const cleanScrapedList = scrapedEmails
    .map((e) => cleanExtractedEmail(e || ""))
    .filter((e): e is string => Boolean(e));

  const founderEmail = profile.founder_emails?.[0] || extra.founder_email || null;
  const managerEmail = profile.manager_emails?.[0] || extra.manager_email || null;

  const hadExistingEmail = Boolean(cleanExtractedEmail(lead.email || ""));
  const hasScrapedEmail = cleanScrapedList.length > 0;
  const nextEmailSource = ranked.primaryEmail
    ? hasScrapedEmail || !hadExistingEmail
      ? emailSource
      : lead.email_source || extra.email_source || null
    : lead.email_source || null;

  // Website-scraped emails are not SMTP/MX verified -> never mark them "valid"
  const nextEmailStatus = ranked.primaryEmail ? "unknown" : lead.email_status;

  const bestPhone = profile.company_phones?.[0] || lead.phone || lead.phone_raw || null;
  const fb = formatSocialUrl(profile.company_facebook || lead.facebook_url, "facebook") || null;
  const ig = formatSocialUrl(profile.company_instagram || lead.instagram_url, "instagram") || null;
  const li = formatSocialUrl(profile.company_linkedin || lead.linkedin_url, "linkedin") || null;

  const normalizedProfile: ComprehensiveLeadRecord = {
    ...profile,
    company_website: resolvedWebsite || profile.company_website || "Not Available",
    company_emails: ranked.allEmails.slice(0, 10),
    founder_emails: normalizeAndRankLeadEmails({
      founderEmails: [
        ...(profile.founder_emails || []),
        ...(Array.isArray(existingProfile.founder_emails) ? existingProfile.founder_emails : []),
        extra.founder_email,
      ],
      website: resolvedWebsite,
    }).allEmails,
    manager_emails: normalizeAndRankLeadEmails({
      managerEmails: [
        ...(profile.manager_emails || []),
        ...(Array.isArray(existingProfile.manager_emails) ? existingProfile.manager_emails : []),
        extra.manager_email,
      ],
      website: resolvedWebsite,
    }).allEmails,
  };

  const updated = await db.leads.update({
    where: { id: lead.id },
    data: {
      website: resolvedWebsite,
      email: ranked.primaryEmail,
      additional_emails: ranked.additionalEmails,
      email_type: ranked.emailType || lead.email_type,
      email_status: nextEmailStatus,
      email_source: nextEmailSource,
      phone: bestPhone,
      facebook_url: fb,
      instagram_url: ig,
      linkedin_url: li,
      extra: {
        ...extra,
        founder_name: profile.founder_name || extra.founder_name,
        founder_email: founderEmail,
        founder_phones: profile.founder_phones?.length ? profile.founder_phones : extra.founder_phones,
        founder_socials: profile.founder_socials?.length ? profile.founder_socials : extra.founder_socials,
        manager_name: profile.manager_name || extra.manager_name,
        manager_email: managerEmail,
        manager_phones: profile.manager_phones?.length ? profile.manager_phones : extra.manager_phones,
        manager_socials: profile.manager_socials?.length ? profile.manager_socials : extra.manager_socials,
        company_email: ranked.primaryEmail || extra.company_email || null,
        company_emails: ranked.allEmails,
        email_source: nextEmailSource,
        twitter_url: profile.company_twitter || extra.twitter_url,
        tiktok_url: profile.company_tiktok || extra.tiktok_url,
        youtube_url: profile.company_youtube || extra.youtube_url,
        profile: normalizedProfile,
      },
      ...(options.markContacted && ranked.primaryEmail ? { status: "contacted" } : {}),
    },
  });

  if (!hadExistingEmail && ranked.primaryEmail && lead.search_id) {
    await reconcileSearchEnrichedCount(lead.user_id, lead.search_id);
  }

  return updated || lead;
}

/**
 * Formats an unpersisted/ad-hoc scraped profile with validated, deduped emails and source metadata.
 */
export function normalizeAdhocScrapedProfile(
  profile: ComprehensiveLeadRecord,
  fallbackSite?: string
) {
  const website = isValidWebsiteValue(profile.company_website)
    ? profile.company_website
    : isValidWebsiteValue(fallbackSite)
      ? fallbackSite
      : profile.company_website;

  const ranked = normalizeAndRankLeadEmails({
    founderEmails: profile.founder_emails,
    companyEmails: profile.company_emails,
    managerEmails: profile.manager_emails,
    website,
  });

  return {
    ...profile,
    company_website: website || "Not Available",
    email: ranked.primaryEmail,
    additional_emails: ranked.additionalEmails,
    company_emails: ranked.allEmails.slice(0, 10),
    email_type: ranked.emailType,
    email_status: ranked.primaryEmail ? "unknown" : null,
    email_source: ranked.primaryEmail ? "web_scrape" : null,
  };
}
