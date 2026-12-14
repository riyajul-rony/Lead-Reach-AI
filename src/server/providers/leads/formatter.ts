import { formatSocialUrl, normalizeAndRankLeadEmails } from "./enrichment";
import { normalizeMetaAdStartDateIso } from "@/lib/meta-ads-date";
import { cleanMetaAdUrl, hasUnresolvedTemplatePlaceholder } from "@/lib/meta-ads-url";
import { normalizePersonName } from "@/lib/person-name";
import {
  classifyLeadSeniority,
  orderDecisionMakersByPrimaryPriority,
} from "@/lib/seniority-classifier";

/**
 * Standardizes raw database lead records into the 18-attribute comprehensive structure
 * for table rendering, TSV/CSV export, and modal inspections.
 */
export function formatLeadRecord(r: any, locationHint = "") {
  const name = r.company_name || r.companyName || "Business";
  const loc = r.address || r.city || locationHint || "Not Available";
  const phone = (r.phone || r.phone_raw || r.phoneRaw || r.phoneE164 || "").replace(/^\+/, "").trim();
  const prof = r.extra?.profile;

  const ranked = normalizeAndRankLeadEmails({
    founderEmails: prof?.founder_emails,
    companyEmails: [
      r.email,
      ...(Array.isArray(r.additional_emails) ? r.additional_emails : []),
      ...(Array.isArray(prof?.company_emails) ? prof.company_emails : []),
      ...(Array.isArray(r.extra?.company_emails) ? r.extra.company_emails : []),
      r.extra?.company_email,
    ],
    managerEmails: prof?.manager_emails,
    website: r.website || prof?.company_website,
  });

  const companyEmails: string[] = ranked.allEmails;

  const companyPhones: string[] = prof?.company_phones?.length
    ? prof.company_phones
    : phone
    ? [phone]
    : [];

  const isLinkedInLead = Boolean(
    r.source === "linkedin" ||
      r.extra?.source === "linkedin" ||
      (Array.isArray(r.extra?.decision_makers) && r.extra.decision_makers.length > 0)
  );
  const rawFounderName = prof?.founder_name || r.extra?.founder_name || undefined;
  const rawManagerName = prof?.manager_name || r.extra?.manager_name || undefined;
  const founderName =
    rawFounderName && isLinkedInLead ? normalizePersonName(rawFounderName) : rawFounderName;
  const managerName =
    rawManagerName && isLinkedInLead ? normalizePersonName(rawManagerName) : rawManagerName;

  const founderEmailsList = founderName && prof?.founder_emails?.length
    ? prof.founder_emails
    : founderName && r.extra?.founder_email
    ? [r.extra.founder_email]
    : [];

  const founderPhonesList = founderName && prof?.founder_phones?.length
    ? prof.founder_phones
    : founderName && r.extra?.founder_phones?.length
    ? r.extra.founder_phones
    : [];

  const founderSocialsList = founderName && prof?.founder_socials?.length
    ? prof.founder_socials
    : founderName && r.extra?.founder_socials?.length
    ? r.extra.founder_socials
    : [];

  const managerEmailsList = managerName && prof?.manager_emails?.length
    ? prof.manager_emails
    : managerName && r.extra?.manager_email
    ? [r.extra.manager_email]
    : [];

  const managerPhonesList = managerName && prof?.manager_phones?.length
    ? prof.manager_phones
    : managerName && r.extra?.manager_phones?.length
    ? r.extra.manager_phones
    : [];

  const managerSocialsList = managerName && prof?.manager_socials?.length
    ? prof.manager_socials
    : managerName && r.extra?.manager_socials?.length
    ? r.extra.manager_socials
    : [];

  const rawWebsite = r.website || prof?.company_website || undefined;
  const isMetaLead = Boolean(
    r.source === "meta_ads" || r.extra?.source === "meta_ads" || r.extra?.meta_page_id
  );
  const cleanedMetaWebsite =
    rawWebsite && (isMetaLead || hasUnresolvedTemplatePlaceholder(rawWebsite))
      ? cleanMetaAdUrl(rawWebsite)
      : null;
  const resolvedWebsite =
    isMetaLead || hasUnresolvedTemplatePlaceholder(rawWebsite)
      ? cleanedMetaWebsite?.cleanUrl
      : rawWebsite;

  const formattedDecisionMakers = Array.isArray(r.extra?.decision_makers)
    ? (isLinkedInLead
        ? orderDecisionMakersByPrimaryPriority(
            r.extra.decision_makers.map((dm: any) =>
              dm && typeof dm === "object"
                ? {
                    ...dm,
                    name: dm.name ? normalizePersonName(dm.name) : dm.name,
                    seniority: classifyLeadSeniority(dm.title, dm.seniority),
                  }
                : dm
            )
          )
        : r.extra.decision_makers)
    : [];

  const resolvedSeniority = isLinkedInLead
    ? classifyLeadSeniority(
        formattedDecisionMakers[0]?.title || r.extra?.job_title,
        formattedDecisionMakers[0]?.seniority || r.extra?.seniority
      )
    : r.extra?.seniority;

  const formattedExtra =
    r.extra && typeof r.extra === "object" && isLinkedInLead
      ? {
          ...r.extra,
          seniority: resolvedSeniority,
          decision_makers: formattedDecisionMakers,
        }
      : r.extra || undefined;

  return {
    id: r.id || undefined,
    search_id: r.search_id || undefined,
    // 1-10 Company details
    company_name: name,
    email: ranked.primaryEmail || r.email || undefined,
    email_status: r.email_status || undefined,
    email_verification_status: r.email_verification_status || undefined,
    email_verification_provider: r.email_verification_provider || undefined,
    email_verified_at: r.email_verified_at
      ? new Date(r.email_verified_at).toISOString()
      : undefined,
    email_type: r.email_type || ranked.emailType || undefined,
    email_source: r.email_source || r.extra?.email_source || undefined,
    additional_emails: ranked.additionalEmails,
    company_emails: companyEmails,
    company_phones: companyPhones,
    company_website: resolvedWebsite,
    company_facebook: formatSocialUrl(prof?.company_facebook || r.facebook_url, "facebook"),
    company_instagram: formatSocialUrl(prof?.company_instagram || r.instagram_url, "instagram"),
    company_linkedin: formatSocialUrl(prof?.company_linkedin || r.linkedin_url, "linkedin"),
    company_tiktok: formatSocialUrl(prof?.company_tiktok, "tiktok"),
    company_youtube: formatSocialUrl(prof?.company_youtube, "youtube"),
    company_location: loc,
    address: r.address || loc,
    city: r.city || locationHint,
    state: r.state || r.extra?.person_state || undefined,
    country: r.country || r.extra?.person_country || undefined,

    // 11-14 Founder details
    founder_name: founderName,
    founder_phones: founderPhonesList,
    founder_emails: founderEmailsList,
    founder_socials: founderSocialsList,

    // 15-18 Manager details
    manager_name: managerName,
    manager_emails: managerEmailsList,
    manager_phones: managerPhonesList,
    manager_socials: managerSocialsList,

    // Aliases
    phone: phone || undefined,
    website: isMetaLead || hasUnresolvedTemplatePlaceholder(r.website) ? cleanedMetaWebsite?.cleanUrl : r.website || undefined,
    rating: r.rating ? Number(r.rating) : undefined,
    facebook_url: formatSocialUrl(prof?.company_facebook || r.facebook_url, "facebook"),
    instagram_url: formatSocialUrl(prof?.company_instagram || r.instagram_url, "instagram"),
    linkedin_url: formatSocialUrl(prof?.company_linkedin || r.linkedin_url, "linkedin"),

    // Meta Ads / LinkedIn / Source specific attributes
    ad_count: r.extra?.ad_count || undefined,
    ad_snippet: r.extra?.ad_snippet || undefined,
    ad_library_url: r.extra?.ad_library_url || undefined,
    platforms: r.extra?.platforms || undefined,
    start_date: normalizeMetaAdStartDateIso(
      r.extra?.start_date || r.extra?.first_seen_date || r.extra?.ads?.[0]?.startDate
    ),
    decision_makers: formattedDecisionMakers,
    company_size: r.extra?.company_size || (isLinkedInLead ? "Unknown" : undefined),
    industry: r.extra?.industry || (isLinkedInLead ? (r.business_type && r.business_type !== "B2B" ? r.business_type : "Unknown") : r.business_type) || undefined,
    extra: formattedExtra,
  };
}
