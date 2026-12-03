import { Suspense } from "react";
import Link from "next/link";
import { Building2, ChevronLeft, ChevronRight, Mail, Plus, Search, Users } from "lucide-react";
import { requireUser } from "@/server/auth/guards";
import { db } from "@/server/db";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { OutreachTabs } from "@/components/outreach/outreach-tabs";

export const metadata = {
  title: "Outreach Leads — Lead Reach AI",
  description: "Browse collected prospect leads with emails and launch targeted outreach campaigns.",
};

const PAGE_SIZE = 25;

export default async function OutreachLeadsPage({
  searchParams,
}: {
  searchParams?: Promise<{ page?: string }>;
}) {
  const user = await requireUser();
  const sp = searchParams ? await searchParams : {};
  const page = Math.max(1, parseInt(sp?.page || "1", 10) || 1);
  const skip = (page - 1) * PAGE_SIZE;

  let loadError: string | null = null;
  let leads: Array<{
    id: string;
    company_name: string;
    email: string | null;
    email_status: string | null;
    source: string;
    city: string | null;
    country: string | null;
    search_id: string | null;
    collected_at: Date;
    extra: any;
  }> = [];
  let totalWithEmail = 0;

  try {
    const [rows, count] = await Promise.all([
      db.leads.findMany({
        where: { user_id: user.id, email: { not: null } },
        select: {
          id: true,
          company_name: true,
          email: true,
          email_status: true,
          source: true,
          city: true,
          country: true,
          search_id: true,
          collected_at: true,
          extra: true,
        },
        orderBy: { collected_at: "desc" },
        skip,
        take: PAGE_SIZE,
      }),
      db.leads.count({
        where: { user_id: user.id, email: { not: null } },
      }),
    ]);
    leads = rows as any;
    totalWithEmail = count;
  } catch (err: any) {
    loadError = err?.message || "Failed to load outreach leads.";
  }

  const totalPages = Math.max(1, Math.ceil(totalWithEmail / PAGE_SIZE));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Cold Outreach"
        description="Automated multi-inbox cold emailing with human-like randomized delays and stop-on-reply protection."
        actions={
          <Link href="/app/outreach/new">
            <Button variant="primary" size="md" icon={<Plus size={16} />}>
              New Campaign
            </Button>
          </Link>
        }
      />

      <Suspense fallback={<div className="h-11 border-b border-border" />}>
        <OutreachTabs activeTab="leads" leadsCount={totalWithEmail} />
      </Suspense>

      {loadError ? (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-700 dark:text-rose-300"
        >
          {loadError}
        </div>
      ) : leads.length === 0 ? (
        <EmptyState
          icon={<Users size={20} />}
          title="No outreach-ready leads with emails yet"
          description="Discover businesses or B2B contacts with email addresses in Lead Generation, then launch a campaign."
          actionLabel="Find Leads"
          actionHref="/app/leads"
          actionIcon={<Search size={14} />}
        />
      ) : (
        <div className="rounded-xl border border-border bg-surface overflow-hidden">
          <div className="px-5 py-4 border-b border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-fg">
                Outreach-Ready Leads ({totalWithEmail.toLocaleString()})
              </h3>
              <p className="text-xs text-muted mt-0.5">
                Showing leads with discovered email addresses ready to import into your next campaign.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Link href="/app/leads">
                <Button variant="secondary" size="sm" icon={<Search size={13} />}>
                  Discover More Leads
                </Button>
              </Link>
              <Link href="/app/outreach/new">
                <Button variant="primary" size="sm" icon={<Plus size={13} />}>
                  Use in Campaign
                </Button>
              </Link>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-bgSubtle border-b border-border text-muted font-medium">
                <tr>
                  <th className="py-2.5 px-4">Contact / Company</th>
                  <th className="py-2.5 px-4">Email</th>
                  <th className="py-2.5 px-4">Source</th>
                  <th className="py-2.5 px-4">Location</th>
                  <th className="py-2.5 px-4 text-right">Campaign Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {leads.map((lead) => {
                  const extra = lead.extra && typeof lead.extra === "object" ? lead.extra : {};
                  const contactName = extra.founder_name || extra.manager_name || null;
                  return (
                    <tr key={lead.id} className="hover:bg-bgSubtle/50 transition-colors">
                      <td className="py-3 px-4">
                        <div className="font-semibold text-fg flex items-center gap-1.5">
                          <Building2 size={13} className="text-muted shrink-0" />
                          <span>{lead.company_name}</span>
                        </div>
                        {contactName && (
                          <div className="text-[11px] text-muted mt-0.5">{contactName}</div>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <div className="inline-flex items-center gap-1.5 font-mono text-fg">
                          <Mail size={12} className="text-primary shrink-0" />
                          <span>{lead.email}</span>
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <Badge variant="neutral" size="sm" className="capitalize">
                          {lead.source.replace(/_/g, " ")}
                        </Badge>
                      </td>
                      <td className="py-3 px-4 text-muted">
                        {[lead.city, lead.country].filter(Boolean).join(", ") || "Unknown"}
                      </td>
                      <td className="py-3 px-4 text-right">
                        {lead.search_id ? (
                          <Link
                            href={`/app/outreach/new?search_id=${lead.search_id}`}
                            className="text-primary hover:underline font-medium"
                          >
                            Launch with search →
                          </Link>
                        ) : (
                          <Link href="/app/outreach/new" className="text-primary hover:underline font-medium">
                            New Campaign →
                          </Link>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <div className="px-5 py-3 border-t border-border flex items-center justify-between text-xs text-muted">
              <span>
                Page {page} of {totalPages}
              </span>
              <div className="flex items-center gap-2">
                {page > 1 && (
                  <Link href={`/app/outreach/leads?page=${page - 1}`}>
                    <Button variant="secondary" size="sm" icon={<ChevronLeft size={13} />}>
                      Previous
                    </Button>
                  </Link>
                )}
                {page < totalPages && (
                  <Link href={`/app/outreach/leads?page=${page + 1}`}>
                    <Button variant="secondary" size="sm" rightIcon={<ChevronRight size={13} />}>
                      Next
                    </Button>
                  </Link>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
