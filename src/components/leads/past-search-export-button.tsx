"use client";

import { useState } from "react";
import { Download, Check, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  STANDARD_EXPORT_HEADERS,
  generateCsvContent,
  formatLeadRowForExport,
} from "@/server/providers/leads/export-helpers";

interface PastSearchExportButtonProps {
  leads: any[];
  searchTitle?: string;
  source?: string;
}

export function PastSearchExportButton({
  leads,
  searchTitle = "leads",
  source = "search",
}: PastSearchExportButtonProps) {
  const [downloaded, setDownloaded] = useState(false);
  const [exportingSheets, setExportingSheets] = useState(false);
  const [sheetUrl, setSheetUrl] = useState<string | null>(null);
  const [sheetMsg, setSheetMsg] = useState<string | null>(null);
  const [needsConnect, setNeedsConnect] = useState(false);

  const handleDownload = () => {
    if (!leads || leads.length === 0) return;
    const rows = leads.map(formatLeadRowForExport);
    const csvContent = generateCsvContent(STANDARD_EXPORT_HEADERS, rows);
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    const cleanTitle = searchTitle.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 30);
    link.download = `leads-${source}-${leads.length}-${cleanTitle}-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    setDownloaded(true);
    setTimeout(() => setDownloaded(false), 2500);
  };

  const handleGoogleSheetsExport = async () => {
    if (!leads || leads.length === 0) return;
    setExportingSheets(true);
    setSheetMsg(null);
    setNeedsConnect(false);
    try {
      const statusRes = await fetch("/api/v1/auth/google/status");
      const statusJson = await statusRes.json().catch(() => null);
      const st = statusJson?.data;
      if (st && !st.sheetsReady) {
        setNeedsConnect(true);
        throw new Error(
          st.reason || "Google Sheets (drive.file) permission is missing. Please connect Google Sheets."
        );
      }

      const rows = leads.map(formatLeadRowForExport);
      const res = await fetch("/api/v1/leads/export/google-sheets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          leads,
          headers: STANDARD_EXPORT_HEADERS,
          rows,
          title: `Lead Reach AI Leads - ${searchTitle} (${new Date().toLocaleDateString()})`,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (data?.sheetsReady === false || data?.connected === false) {
          setNeedsConnect(true);
        }
        throw new Error(data.message || data.error || "Google Sheets export failed");
      }
      if (data.spreadsheetUrl) {
        setSheetUrl(data.spreadsheetUrl);
        window.open(data.spreadsheetUrl, "_blank");
      }
    } catch (err: any) {
      setSheetMsg(err.message || "Google Sheets export failed");
    } finally {
      setExportingSheets(false);
    }
  };

  return (
    <div className="inline-flex flex-wrap items-center gap-2">
      <Button
        variant="secondary"
        size="sm"
        onClick={handleDownload}
        disabled={!leads || leads.length === 0}
        icon={downloaded ? <Check size={13} className="text-success" /> : <Download size={13} />}
        title="Download CSV spreadsheet of these leads"
      >
        {downloaded ? "Downloaded!" : `Download CSV (${leads.length})`}
      </Button>
      <Button
        variant="secondary"
        size="sm"
        onClick={handleGoogleSheetsExport}
        disabled={!leads || leads.length === 0 || exportingSheets}
        loading={exportingSheets}
        title="Export these leads to Google Sheets"
      >
        {exportingSheets ? "Exporting..." : "Google Sheets"}
      </Button>
      {needsConnect && (
        <a
          href="/api/v1/auth/google/start?state=sheets_export"
          className="text-xs font-medium text-brand hover:underline inline-flex items-center gap-1"
        >
          <ExternalLink size={12} /> Connect Google Sheets
        </a>
      )}
      {sheetUrl && (
        <a
          href={sheetUrl}
          target="_blank"
          rel="noreferrer"
          className="text-xs text-success hover:underline inline-flex items-center gap-1"
        >
          Open Sheet <ExternalLink size={11} />
        </a>
      )}
      {sheetMsg && <span className="text-[11px] text-warning">{sheetMsg}</span>}
    </div>
  );
}
