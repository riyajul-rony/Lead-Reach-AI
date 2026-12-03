import { Suspense } from "react";
import Link from "next/link";
import { FileText, Plus } from "lucide-react";
import { requireUser } from "@/server/auth/guards";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { OutreachTabs } from "@/components/outreach/outreach-tabs";

export const metadata = {
  title: "Outreach Templates — Lead Reach AI",
  description: "Manage reusable outreach email templates with spintax, merge tags, and A/B variants.",
};

export default async function OutreachTemplatesPage() {
  await requireUser();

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
        <OutreachTabs activeTab="templates" />
      </Suspense>

      <EmptyState
        icon={<FileText size={20} />}
        title="Outreach Template Library"
        description="Save reusable subject & body templates with merge tags and spintax to launch campaigns faster."
        actionLabel="Create Campaign with Template"
        actionHref="/app/outreach/new"
        actionIcon={<Plus size={14} />}
      />
    </div>
  );
}
