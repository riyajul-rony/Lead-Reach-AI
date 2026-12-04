"use client";

import { useEffect, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, RotateCcw, Home } from "lucide-react";
import { Button } from "@/components/ui/button";
import { executeBoundaryRetry, extractErrorDigest } from "@/lib/error-recovery";

export default function AppSegmentError({
  error,
  retry,
  reset,
}: {
  error: Error & { digest?: string };
  retry?: () => void;
  reset?: () => void;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const digest = extractErrorDigest(error);

  useEffect(() => {
    console.error("[Lead Reach AI App Error Boundary]", digest ? { digest } : error);
  }, [error, digest]);

  const handleRetry = () => {
    startTransition(() => {
      executeBoundaryRetry({
        retry,
        reset,
        routerRefresh: () => router.refresh(),
      });
    });
  };

  return (
    <div className="min-h-[65vh] flex flex-col items-center justify-center p-6 text-center">
      <div className="w-full max-w-md rounded-xl border border-border bg-surface p-8 shadow-sm space-y-6">
        <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400">
          <AlertTriangle size={28} />
        </div>

        <div className="space-y-2">
          <span className="font-mono text-xs font-semibold uppercase tracking-wider text-red-600 dark:text-red-400">
            Application Error
          </span>
          <h1 className="text-2xl font-bold tracking-tight text-fg">
            Something went wrong
          </h1>
          <p className="text-xs sm:text-sm text-muted leading-relaxed">
            An unexpected error occurred while loading this page. Please try again or return to the dashboard.
          </p>
          {digest && (
            <p className="text-[11px] font-mono text-muted">
              Error Digest: {digest}
            </p>
          )}
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
          <Button
            type="button"
            onClick={handleRetry}
            disabled={isPending}
            variant="primary"
            size="sm"
            className="w-full sm:w-auto inline-flex items-center gap-1.5"
          >
            <RotateCcw size={14} className={isPending ? "animate-spin" : ""} />{" "}
            {isPending ? "Retrying..." : "Try Again"}
          </Button>
          <Link href="/app/dashboard" className="w-full sm:w-auto">
            <Button variant="secondary" size="sm" className="w-full inline-flex items-center gap-1.5">
              <Home size={14} /> Go to Dashboard
            </Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
