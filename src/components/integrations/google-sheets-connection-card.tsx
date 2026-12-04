"use client";

import React, { useState } from "react";
import { FileSpreadsheet, ExternalLink, Unlink } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { GoogleConnectionInfo } from "@/server/integrations/google-sheets";

export function GoogleSheetsConnectionCard({
  initialStatus,
  returnTo = "/app/settings/integrations",
}: {
  initialStatus: GoogleConnectionInfo;
  returnTo?: string;
}) {
  const [status, setStatus] = useState<GoogleConnectionInfo>(initialStatus);
  const [disconnecting, setDisconnecting] = useState(false);

  const badgeVariant = status.sheetsReady
    ? "success"
    : status.needsReconnect || (status.connected && !status.hasSheetsScope)
    ? "warning"
    : "warning";

  const badgeLabel = status.sheetsReady
    ? "Connected"
    : status.needsReconnect
    ? "Reconnect Required"
    : status.connected && !status.hasSheetsScope
    ? "Permission Missing"
    : "Not Connected";

  const connectHref = `/api/v1/auth/google/start?state=sheets_settings&returnTo=${encodeURIComponent(
    returnTo
  )}`;

  const handleDisconnect = async () => {
    setDisconnecting(true);
    try {
      const res = await fetch("/api/v1/auth/google/disconnect", { method: "POST" });
      if (res.ok) {
        setStatus((prev) => ({
          ...prev,
          connected: false,
          sheetsReady: false,
          hasSheetsScope: false,
          needsReconnect: false,
          email: undefined,
          reason: "Google Sheets has been disconnected.",
        }));
      }
    } finally {
      setDisconnecting(false);
    }
  };

  return (
    <Card className="hover:border-borderStrong transition-colors duration-150">
      <CardContent className="p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 flex items-center justify-center rounded-[8px] bg-[#0F9D58]/10 text-[#0F9D58] border border-[#0F9D58]/20 shrink-0">
            <FileSpreadsheet size={20} />
          </div>
          <div className="space-y-1">
            <div className="font-semibold text-sm text-fg">Google Sheets (Import &amp; Export)</div>
            <div className="text-xs text-muted">
              {status.sheetsReady && status.email
                ? `Connected as ${status.email} with drive.file permission.`
                : status.reason || "Connect Google to import via Google Picker or export leads to Sheets."}
            </div>
            <div className="text-[11px] text-text-subtle">
              Google sign-in here is used only for Google Sheets — never for email mailboxes.
              {status.sheetsReady && !status.pickerConfigured
                ? " (Note: Google Picker API key env is not set yet; direct export & app-created URL import still work.)"
                : ""}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5 self-end sm:self-center shrink-0">
          <Badge variant={badgeVariant} size="sm" dot>
            {badgeLabel}
          </Badge>

          {!status.sheetsReady ? (
            status.clientConfigured ? (
              <a href={connectHref}>
                <Button variant="primary" size="sm" icon={<ExternalLink size={13} />}>
                  {status.needsReconnect || status.connected ? "Reconnect Sheets" : "Connect Sheets"}
                </Button>
              </a>
            ) : (
              <span className="text-[11px] text-text-muted">OAuth Not Configured</span>
            )
          ) : (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={disconnecting}
              onClick={handleDisconnect}
              icon={<Unlink size={13} />}
            >
              Disconnect
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
