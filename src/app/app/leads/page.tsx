import Link from "next/link";
import {
  Plus,
  Search,
  Send,
  ExternalLink,
  MapPin,
  Globe,
  AlertTriangle,
  Building2,
} from "lucide-react";
import { db } from "@/server/db";
import { requireUser } from "@/server/auth/guards";
import { isApifyConfigured } from "@/server/providers/leads/apify/config";
import { getTrialStatus } from "@/server/billing/trial";
import { listUserLeads, normalizeLeadPageSize } from "@/server/leads/lead-service";
import { listUserLeadLists } from "@/server/leads/lead-list-service";
import { GatheredLeadsTable, type GatheredLeadRow } from "@/components/leads/gathered-leads-table";
import { parsePageParam } from "@/lib/query-params";
import { PageHeader } from "@/components/ui/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Lead Generation — Lead Reach AI",
  description: "Extract business leads from Google Maps, Meta Ads Library, and LinkedIn.",
};

const leadSources = [
  {
    id: "google_maps",
    title: "Google Maps",
    desc: "Search local businesses by keyword & city with deep website email enrichment.",
    badge: "Active",
    icon: <MapPin size={15} />,
  },
  {
    id: "meta_ads",
    title: "Meta Ads Library",
    desc: "Find active advertising brands running Facebook & Instagram sponsored campaigns.",
    badge: "Direct",
    icon: <Globe size={15} />,
  },
  {
    id: "linkedin",
    title: "LinkedIn (B2B)",
    desc: "Export company decision makers, job titles, and B2B professionals.",
    badge: "B2B",
    icon: <Building2 size={15} />,
  },
];

function getSearchRunTitle(source: string | null | undefined, params: Record<string, any>): string {
  const keyword = typeof params.keyword === "string" ? params.keyword.trim() : "";
  if (keyword) return keyword;

  const lines = Array.isArray(params.lines) ? params.lines : [];
  const firstNiche = typeof lines[0]?.niche === "string" ? lines[0].niche.trim() : "";
  if (firstNiche) return lines.length > 1 ? `${firstNiche} (+${lines.length - 1})` : firstNiche;

  const titles = Array.isArray(params.titles)
    ? params.titles.filter((t: unknown): t is string => typeof t === "string" && t.trim().length > 0)
    : Array.isArray(params.jobTitles)
    ? params.jobTitles.filter((t: unknown): t is string => typeof t === "string" && t.trim().length > 0)
    : [];
  const industry = typeof params.industry === "string" ? params.industry.trim() : "";
  if (titles.length > 0 && industry) return `${titles.slice(0, 2).join(", ")} · ${industry}`;
  if (titles.length > 0) return titles.slice(0, 2).join(", ");
  if (industry) return industry;

  if (source === "linkedin") return "LinkedIn B2B Search";
  if (source === "meta_ads") return "Meta Ads Search";
  if (source === "google_maps") return "Google Maps Search";
  return "Search Run";
}

export default async function LeadsOverviewPage({
  searchParams,
}: {
  searchParams?: Promise<{
    page?: string;
    pageSize?: string;
    q?: string;
    source?: string;
    email_status?: string;
    list_id?: string;
  }>;
}) {
  const user = await requireUser();
  const userId = user.id;

  const sp = searchParams ? await searchParams : {};
  const currentPage = parsePageParam(sp.page);
  const pageSize = normalizeLeadPageSize(sp.pageSize);
  const qFilter = typeof sp.q === "string" ? sp.q : "";
  const sourceFilter = typeof sp.source === "string" ? sp.source : "";
  const emailStatusFilter = typeof sp.email_status === "string" ? sp.email_status : "";
  const listIdFilter = typeof sp.list_id === "string" ? sp.list_id : "";

  const [leadsResult, userLists, searches, configured, trialStatus] = await Promise.all([
    listUserLeads(userId, {
      page: currentPage,
      pageSize,
      q: qFilter,
      source: sourceFilter,
      emailStatus: emailStatusFilter,
      listId: listIdFilter,
    }),
    listUserLeadLists(userId),
    db.lead_searches.findMany({
      where: { user_id: userId },
      take: 6,
      orderBy: { created_at: "desc" },
      select: {
        id: true,
        source: true,
        status: true,
        found_count: true,
        enriched_count: true,
        created_at: true,
        params: true,
      },
    }),
    isApifyConfigured(),
    getTrialStatus(userId).catch(() => null),
  ]);

  const trialExpired = trialStatus?.status === "expired";

  const serializedLeads: GatheredLeadRow[] = (leadsResult.leads || []).map((l: any) => ({
    ...l,
    rating: l.rating != null ? Number(l.rating) : null,
    tags: Array.isArray(l.tags) ? l.tags : [],
    collected_at: l.collected_at ? new Date(l.collected_at).toISOString() : null,
  }));

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <PageHeader
        title="Lead Generation"
        description="Extract business leads with automated email finding, deduplication, and 1-click outreach."
        actions={
          <div className="flex items-center gap-2">
            <Link href="/app/outreach/new">
              <Button variant="secondary" size="sm" icon={<Send size={14} />}>
                Launch Outreach
              </Button>
            </Link>
            {configured && !trialExpired ? (
              <Link href="/app/leads/google_maps">
                <Button variant="primary" size="sm" icon={<Plus size={14} />}>
                  New Search
                </Button>
              </Link>
            ) : (
              <span
                title={
                  trialExpired
                    ? "Your free trial has ended. Upgrade at Billing to run new searches."
                    : "Lead generation service is not configured yet."
                }
              >
                <Button variant="primary" size="sm" icon={<Plus size={14} />} disabled>
                  New Search
                </Button>
              </span>
            )}
          </div>
        }
      />

      {/* Service Not Configured Banner */}
      {!configured && (
        <div className="rounded-xl border border-warning/30 bg-warningBg p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="grid h-9 w-9 place-items-center rounded-lg bg-surface border border-warning/30 text-warning shrink-0">
              <AlertTriangle size={18} />
            </div>
            <div>
              <h3 className="font-semibold text-sm text-fg">Service not configured, contact admin</h3>
              <p className="mt-0.5 text-xs text-muted leading-relaxed">
                The lead generation engine has not been configured with an active server provider key yet. Please contact your system administrator.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Sources Grid */}
      <div className="grid gap-4 md:grid-cols-3">
        {leadSources.map((s) => (
          <Link
            key={s.id}
            href={`/app/leads/${s.id}`}
            className="rounded-[8px] border border-border bg-surface p-5 hover:border-borderStrong transition-colors duration-150 flex flex-col justify-between group"
          >
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-[7px] bg-bg-subtle border border-border flex items-center justify-center text-text-muted shrink-0 group-hover:border-borderStrong transition-colors">
                    {s.icon}
                  </div>
                  <span className="font-semibold text-sm text-text">{s.title}</span>
                </div>
                <Badge variant={s.id === "google_maps" ? "success" : "neutral"} size="sm" dot={s.id === "google_maps"}>
                  {s.badge}
                </Badge>
              </div>
              <p className="text-xs text-text-muted leading-relaxed line-clamp-2">{s.desc}</p>
            </div>
            <div className="mt-4 pt-3 border-t border-border flex items-center justify-between text-xs font-medium text-text">
              <span>Launch Search Form</span>
              <span className="text-text-subtle group-hover:text-text group-hover:translate-x-0.5 transition-all">
                →
              </span>
            </div>
          </Link>
        ))}
      </div>

      {/* Recent Search Runs History */}
      {searches && searches.length > 0 && (
        <div className="rounded-[8px] border border-border bg-surface p-5 space-y-3 transition-colors duration-150 hover:border-borderStrong">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-text flex items-center gap-2">
                <Search size={15} className="text-text-muted" /> Recent Search Runs
              </h2>
              <p className="text-xs text-text-muted mt-0.5">Past search runs automatically saved in your tenant database.</p>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {searches.map((s: any) => {
              const params = typeof s.params === "object" && s.params !== null ? s.params : {};
              const isCompleted = s.status === "completed";
              return (
                <Link
                  key={s.id}
                  href={`/app/leads/searches/${s.id}`}
                  className="rounded-[8px] border border-border bg-bg-subtle p-3.5 hover:border-borderStrong transition-colors block"
                >
                  <div className="flex items-start justify-between">
                    <span className="font-medium text-xs text-text truncate max-w-[180px]">
                      {getSearchRunTitle(s.source, params)}
                    </span>
                    <Badge variant={isCompleted ? "success" : "warning"} size="sm" dot>
                      {s.status || "completed"}
                    </Badge>
                  </div>
                  <div className="mt-1.5 text-[11px] text-text-muted flex items-center gap-1">
                    <MapPin size={11} className="text-text-subtle" /> {params.location || params.country || "Anywhere"}
                  </div>
                  <div className="mt-2 flex items-center justify-between text-[11px] text-text-muted border-t border-border pt-2">
                    <span>
                      Found: <strong className="text-text">{s.found_count ?? 0}</strong>
                    </span>
                    <span className="font-medium text-text flex items-center gap-1 hover:underline">
                      View Leads <ExternalLink size={10} />
                    </span>
                  </div>
                </Link>
              );
            })}
          </div>
        </div>
      )}

      {/* Interactive Gathered Leads Table */}
      <GatheredLeadsTable
        initialLeads={serializedLeads}
        initialTotal={leadsResult.total}
        initialPage={leadsResult.page}
        initialPageSize={leadsResult.pageSize}
        initialLists={userLists}
        initialFilters={{
          q: qFilter,
          source: sourceFilter,
          emailStatus: emailStatusFilter,
          listId: listIdFilter,
        }}
      />
    </div>
  );
}
