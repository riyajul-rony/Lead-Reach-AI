"use client";

import { useEffect, useTransition } from "react";
import { executeBoundaryRetry, extractErrorDigest } from "@/lib/error-recovery";
import { THEME_PRE_PAINT_SCRIPT } from "@/lib/theme";

export default function GlobalDocumentError({
  error,
  retry,
  reset,
}: {
  error: Error & { digest?: string };
  retry?: () => void;
  reset?: () => void;
}) {
  const [isPending, startTransition] = useTransition();
  const digest = extractErrorDigest(error);

  useEffect(() => {
    if (digest) {
      console.error("[Lead Reach AI Global Error]", { digest });
    }
  }, [digest]);

  const handleRetry = () => {
    startTransition(() => {
      executeBoundaryRetry({ retry, reset });
    });
  };

  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: THEME_PRE_PAINT_SCRIPT,
          }}
        />
      </head>
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "24px",
          fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
          backgroundColor: "#0a0a0c",
          color: "#f4f4f5",
        }}
      >
        <div
          style={{
            width: "100%",
            maxWidth: "28rem",
            borderRadius: "12px",
            border: "1px solid #27272a",
            backgroundColor: "#141418",
            padding: "32px",
            textAlign: "center",
          }}
        >
          <p
            style={{
              margin: "0 0 8px",
              fontSize: "12px",
              fontWeight: 600,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              color: "#f87171",
            }}
          >
            Application Error
          </p>
          <h1 style={{ margin: "0 0 12px", fontSize: "24px", fontWeight: 700 }}>
            Something went wrong
          </h1>
          <p style={{ margin: "0 0 12px", fontSize: "14px", color: "#a1a1aa", lineHeight: 1.5 }}>
            An unexpected error occurred while rendering this page. Please try again or return to the dashboard.
          </p>
          {digest && (
            <p
              style={{
                margin: "0 0 20px",
                fontSize: "12px",
                fontFamily: "monospace",
                color: "#a1a1aa",
              }}
            >
              Error Digest: {digest}
            </p>
          )}
          <div style={{ display: "flex", gap: "12px", justifyContent: "center", flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={handleRetry}
              disabled={isPending}
              style={{
                cursor: "pointer",
                padding: "8px 16px",
                borderRadius: "8px",
                border: "none",
                backgroundColor: "#10b981",
                color: "#041b11",
                fontSize: "13px",
                fontWeight: 600,
              }}
            >
              {isPending ? "Retrying..." : "Try Again"}
            </button>
            <a
              href="/app/dashboard"
              style={{
                display: "inline-flex",
                alignItems: "center",
                padding: "8px 16px",
                borderRadius: "8px",
                border: "1px solid #27272a",
                color: "#f4f4f5",
                fontSize: "13px",
                fontWeight: 500,
                textDecoration: "none",
              }}
            >
              Go to Dashboard
            </a>
          </div>
        </div>
      </body>
    </html>
  );
}
