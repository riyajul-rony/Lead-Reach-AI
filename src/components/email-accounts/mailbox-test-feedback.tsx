"use client";

import React from "react";
import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import type { MailboxTestBannerState } from "@/lib/mailbox-test";

export function MailboxTestFeedback({ state }: { state: MailboxTestBannerState }) {
  if (state.status === "testing") {
    return (
      <div
        role="status"
        aria-live="polite"
        className="mt-2 p-3 rounded-lg text-xs border border-border bg-bgSubtle text-muted flex items-center gap-2"
      >
        <Loader2 size={14} className="animate-spin text-primary shrink-0" />
        <span>{state.summary}</span>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className={`mt-2 p-3 rounded-lg text-xs border space-y-2 ${
        state.ok
          ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20"
          : "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20"
      }`}
    >
      <div className="flex items-center gap-2 font-semibold">
        {state.ok ? (
          <CheckCircle2 size={14} className="shrink-0" />
        ) : (
          <AlertCircle size={14} className="shrink-0" />
        )}
        <span>{state.summary}</span>
      </div>

      {(state.smtp || state.imap) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-[11px]">
          {state.smtp && (
            <div
              className={`rounded-md border px-2.5 py-1.5 ${
                state.smtp.ok
                  ? "border-emerald-500/25 bg-emerald-500/5"
                  : "border-rose-500/25 bg-rose-500/5"
              }`}
            >
              <div className="font-semibold flex items-center gap-1.5">
                {state.smtp.ok ? <CheckCircle2 size={12} /> : <AlertCircle size={12} />}
                <span>
                  {state.smtp.title}: {state.smtp.ok ? "Passed" : "Failed"}
                </span>
              </div>
              <p className="mt-0.5 opacity-90 break-words">{state.smtp.detail}</p>
            </div>
          )}

          {state.imap && (
            <div
              className={`rounded-md border px-2.5 py-1.5 ${
                state.imap.ok
                  ? "border-emerald-500/25 bg-emerald-500/5"
                  : "border-rose-500/25 bg-rose-500/5"
              }`}
            >
              <div className="font-semibold flex items-center gap-1.5">
                {state.imap.ok ? <CheckCircle2 size={12} /> : <AlertCircle size={12} />}
                <span>
                  {state.imap.title}: {state.imap.ok ? "Passed" : "Failed"}
                </span>
              </div>
              <p className="mt-0.5 opacity-90 break-words">{state.imap.detail}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
