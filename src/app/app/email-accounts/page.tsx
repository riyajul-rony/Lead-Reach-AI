import { Suspense } from "react";
import type { Metadata } from "next";
import { requireUser } from "@/server/auth/guards";
import { listEmailAccounts } from "@/server/email/account-service";
import { effectiveDailyLimit } from "@/lib/mailbox-daily-limit";
import { getTrialStatus } from "@/server/billing/trial";
import {
  EmailAccountsManager,
  type EmailAccount,
} from "@/components/email-accounts/email-accounts-manager";

export const metadata: Metadata = {
  title: "Email Accounts — Lead Reach AI",
  description:
    "Connect, verify, and manage your SMTP and IMAP mailboxes in one place using an App Password.",
  robots: {
    index: false,
    follow: false,
  },
};

function EmailAccountsSkeleton() {
  return (
    <div className="mx-auto max-w-6xl space-y-6 animate-pulse">
      <div className="h-10 w-64 bg-bgSubtle rounded-[8px]" />
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-20 bg-bgSubtle rounded-xl" />
        ))}
      </div>
      <div className="h-80 bg-bgSubtle rounded-xl" />
    </div>
  );
}

export default async function TopLevelEmailAccountsPage() {
  const user = await requireUser();

  let initialAccounts: EmailAccount[] = [];
  let trialExpired = false;
  let initialError: string | null = null;

  try {
    const [accountsRaw, trialStatus] = await Promise.all([
      listEmailAccounts(user.id),
      getTrialStatus(user.id).catch(() => null),
    ]);
    trialExpired = trialStatus?.status === "expired";
    initialAccounts = (accountsRaw || []).map((a: any) => ({
      ...a,
      hourly_limit: a.hourly_limit || 25,
      daily_limit: a.daily_limit ?? 50,
      effective_daily_limit: a.effective_daily_limit ?? effectiveDailyLimit(a),
      status: a.status || "active",
    }));
  } catch (err: any) {
    initialError = err?.message || "Failed to load email accounts.";
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <Suspense fallback={<EmailAccountsSkeleton />}>
        <EmailAccountsManager
          initialAccounts={initialAccounts}
          trialExpired={trialExpired}
          initialError={initialError}
        />
      </Suspense>
    </div>
  );
}
