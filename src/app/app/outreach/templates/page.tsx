import { Suspense } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { requireUser } from "@/server/auth/guards";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { OutreachTabs } from "@/components/outreach/outreach-tabs";
import { TemplateLibraryClient } from "@/components/outreach/template-library-client";
import { listOutreachTemplates } from "@/server/email/template-library-service";

export const metadata = {
  title: "Outreach Templates — Lead Reach AI",
  description: "Manage reusable outreach email templates with spintax, merge tags, and A/B variants.",
};

const PAGE_SIZE = 20;

export default async function OutreachTemplatesPage({
  searchParams,
}: {
  searchParams?: Promise<{ page?: string }>;
}) {
  const user = await requireUser();
  const sp = searchParams ? await searchParams : {};
  const page = Math.max(1, parseInt(sp?.page || "1", 10) || 1);

  let loadError: string | null = null;
  let result = {
    templates: [] as any[],
    total: 0,
    page,
    pageSize: PAGE_SIZE,
    workspaceId: "",
  };

  try {
    result = await listOutreachTemplates(user.id, { page, pageSize: PAGE_SIZE });
  } catch (err: any) {
    loadError = err?.message || "Failed to load outreach templates.";
  }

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
        <OutreachTabs activeTab="templates" templatesCount={result.total} />
      </Suspense>

      <TemplateLibraryClient
        initialTemplates={result.templates}
        initialTotal={result.total}
        initialPage={result.page}
        pageSize={result.pageSize}
        workspaceId={result.workspaceId}
        initialLoadError={loadError}
      />
    </div>
  );
}
