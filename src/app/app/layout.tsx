import type { Metadata } from "next";
import React from "react";
import Link from "next/link";
import {
  Home,
  LayoutDashboard,
  Share2,
  Search,
  Layers,
  Users,
  Mail,
  AtSign,
  Flame,
  Repeat2,
  MessageSquareReply,
  Settings,
  Shield,
  User,
} from "lucide-react";
import { getSessionUser } from "@/server/auth/session";
import { isAdminRole } from "@/server/auth/permissions";
import { getSiteBranding } from "@/server/branding";
import { isUserWorkspaceSendingPaused } from "@/server/workspace/sending-control";
import { getTrialStatus } from "@/server/billing/trial";
import { SidebarProvider, Sidebar, Topbar, NavSection } from "@/components/ui";
import { UserMenu } from "@/components/layout/user-menu";
import { BrandLogo } from "@/components/brand/brand-logo";
import { TrialBanner } from "@/components/billing/trial-banner";

export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
  },
};

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const [session, branding] = await Promise.all([
    getSessionUser(),
    getSiteBranding(),
  ]);
  const isAdmin = isAdminRole(session?.user?.role);
  const [wsPause, trialStatus] = session?.user?.id
    ? await Promise.all([
        isUserWorkspaceSendingPaused(session.user.id).catch(() => ({ paused: false, reason: null })),
        getTrialStatus(session.user.id).catch(() => null),
      ])
    : [{ paused: false, reason: null }, null];

  const sections: NavSection[] = [
    {
      title: "Workspace",
      items: [
        { id: "hub", label: "Hub", href: "/app", icon: <Home className="w-4 h-4" strokeWidth={1.5} /> },
        { id: "dashboard", label: "Dashboard", href: "/app/dashboard", icon: <LayoutDashboard className="w-4 h-4" strokeWidth={1.5} /> },
      ],
    },
    {
      title: "Automations",
      items: [
        { id: "social", label: "Social Auto Post", href: "/app/social", icon: <Share2 className="w-4 h-4" strokeWidth={1.5} /> },
        {
          id: "leads",
          label: "Lead Generation",
          href: "/app/leads",
          icon: <Search className="w-4 h-4" strokeWidth={1.5} />,
          subItems: [
            { id: "leads-gmaps", label: "Google Maps", href: "/app/leads/google_maps" },
            { id: "leads-meta", label: "Meta Ads Library", href: "/app/leads/meta_ads" },
            { id: "leads-linkedin", label: "LinkedIn (B2B)", href: "/app/leads/linkedin" },
          ],
        },
        { id: "email-accounts", label: "Email Accounts", href: "/app/email-accounts", icon: <AtSign className="w-4 h-4" strokeWidth={1.5} /> },
        { id: "outreach", label: "Cold Outreach", href: "/app/outreach", icon: <Mail className="w-4 h-4" strokeWidth={1.5} /> },
        { id: "warmup", label: "Warm-up", href: "/app/warmup", icon: <Flame className="w-4 h-4" strokeWidth={1.5} /> },
        { id: "followup", label: "Follow-up", href: "/app/followup", icon: <Repeat2 className="w-4 h-4" strokeWidth={1.5} /> },
      ],
    },
    {
      title: "Communications",
      items: [
        { id: "replies", label: "Inbox & Replies", href: "/app/replies", icon: <MessageSquareReply className="w-4 h-4" strokeWidth={1.5} /> },
      ],
    },
    {
      title: "Settings",
      items: [
        { id: "settings", label: "Account Settings", href: "/app/settings/profile", icon: <Settings className="w-4 h-4" strokeWidth={1.5} /> },
      ],
    },
  ];

  if (isAdmin) {
    sections.push({
      title: "Administration",
      items: [
        {
          id: "admin-panel",
          label: "Control Center",
          href: "/admin",
          icon: <Shield className="w-4 h-4 text-accent" strokeWidth={1.5} />,
          badge: "Staff",
        },
      ],
    });
  }

  const userInitial = session?.user?.name ? session.user.name.charAt(0).toUpperCase() : "U";

  return (
    <SidebarProvider>
      <div className="flex min-h-screen bg-bg text-text">
        {/* Clean 240px Collapsible Sidebar */}
        <Sidebar
          sections={sections}
          header={
            <Link href="/app" className="flex items-center gap-2 overflow-hidden py-1">
              <BrandLogo
                siteName={branding.site_name}
                logoUrl={branding.logo_url}
                logoDarkUrl={branding.logo_dark_url}
                size="sm"
              />
            </Link>
          }
        />

        {/* Content Area */}
        <div className="flex-1 flex flex-col min-w-0">
          <Topbar
            breadcrumbs={[
              { label: branding.site_name, href: "/app" },
              { label: "Workspace" },
            ]}
            userSlot={
              session?.user ? (
                <UserMenu user={session.user} isAdmin={isAdmin} />
              ) : null
            }
          />
          <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1200px] w-full mx-auto">
            <TrialBanner trial={trialStatus} />
            {wsPause.paused && (
              <div
                role="alert"
                className="mb-6 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-700 dark:text-rose-300"
              >
                <div className="font-semibold">Workspace Sending Paused</div>
                <p className="text-xs mt-1">
                  All campaign, follow-up, and warm-up sending for your workspace has been temporarily paused by an administrator.
                  {wsPause.reason ? ` Reason: ${wsPause.reason}` : ""}
                </p>
              </div>
            )}
            {children}
          </main>
        </div>
      </div>
    </SidebarProvider>
  );
}
