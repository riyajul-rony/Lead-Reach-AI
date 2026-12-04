"use client";

import React, { useState, useEffect } from "react";
import { FileSpreadsheet, RefreshCw, AlertCircle, Check, ExternalLink, Link2 } from "lucide-react";
import { ColumnMappingState } from "./csv-importer";

interface GoogleSheetImporterProps {
  onValidated: (result: {
    recipients: any[];
    summary: {
      total: number;
      valid: number;
      duplicates: number;
      suppressed: number;
      invalidSyntax: number;
    };
    preview: any[];
    sheetTitle: string;
    spreadsheetId: string;
  }) => void;
  isProcessing?: boolean;
}

interface GoogleSheetsConnState {
  connected: boolean;
  sheetsReady: boolean;
  hasSheetsScope: boolean;
  needsReconnect: boolean;
  email?: string;
  reason?: string;
  purposeNote?: string;
  clientConfigured?: boolean;
  pickerConfigured?: boolean;
}

declare global {
  interface Window {
    gapi?: any;
    google?: any;
  }
}

async function loadGooglePickerScript(): Promise<void> {
  if (typeof window === "undefined") throw new Error("Google Picker only runs in the browser");
  if (window.google?.picker) return;
  await new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[src="https://apis.google.com/js/api.js"]');
    if (existing) {
      if (window.gapi) {
        window.gapi.load("picker", { callback: () => resolve(), onerror: () => reject(new Error("Failed to load Google Picker")) });
        return;
      }
      existing.addEventListener("load", () => {
        window.gapi?.load("picker", { callback: () => resolve(), onerror: () => reject(new Error("Failed to load Google Picker")) });
      });
      existing.addEventListener("error", () => reject(new Error("Failed to load Google API script")));
      return;
    }
    const script = document.createElement("script");
    script.src = "https://apis.google.com/js/api.js";
    script.async = true;
    script.onload = () => {
      window.gapi?.load("picker", {
        callback: () => resolve(),
        onerror: () => reject(new Error("Failed to initialize Google Picker")),
      });
    };
    script.onerror = () => reject(new Error("Failed to load Google Picker script"));
    document.head.appendChild(script);
  });
}

function autoDetectMapping(headers: string[]): ColumnMappingState {
  const mapping: ColumnMappingState = {
    email: "",
    first_name: "",
    last_name: "",
    company: "",
    website: "",
    job_title: "",
  };

  for (const h of headers) {
    const clean = h.toLowerCase().replace(/[^a-z0-9]/g, "_");

    if (!mapping.email && /^(email|e_mail|mail|contact_email|business_email)$/.test(clean)) {
      mapping.email = h;
    } else if (!mapping.first_name && /^(first_name|firstname|fname|first)$/.test(clean)) {
      mapping.first_name = h;
    } else if (!mapping.last_name && /^(last_name|lastname|lname|last)$/.test(clean)) {
      mapping.last_name = h;
    } else if (!mapping.first_name && /^(name|full_name|fullname|contact_name|person)$/.test(clean)) {
      mapping.first_name = h;
    } else if (!mapping.company && /^(company|company_name|business|organization|firm|employer)$/.test(clean)) {
      mapping.company = h;
    } else if (!mapping.website && /^(website|url|domain|web|site)$/.test(clean)) {
      mapping.website = h;
    } else if (!mapping.job_title && /^(job_title|title|role|position|occupation)$/.test(clean)) {
      mapping.job_title = h;
    }
  }

  if (!mapping.email) {
    const loose = headers.find((h) => h.toLowerCase().includes("email"));
    if (loose) mapping.email = loose;
  }

  return mapping;
}

export function GoogleSheetImporter({ onValidated, isProcessing }: GoogleSheetImporterProps) {
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [connState, setConnState] = useState<GoogleSheetsConnState | null>(null);
  const [pickingSheet, setPickingSheet] = useState(false);
  const [selectedSheetId, setSelectedSheetId] = useState("");
  const [selectedSheetName, setSelectedSheetName] = useState("");
  const [customUrlOrId, setCustomUrlOrId] = useState("");

  // Sheet Data
  const [readingSheet, setReadingSheet] = useState(false);
  const [tabs, setTabs] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState("");
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<Array<Record<string, string>>>([]);
  const [sheetTitle, setSheetTitle] = useState("");
  const [mapping, setMapping] = useState<ColumnMappingState>({
    email: "",
    first_name: "",
    last_name: "",
    company: "",
    website: "",
    job_title: "",
  });

  const [validating, setValidating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    fetchConnectionState();
  }, []);

  const fetchConnectionState = async () => {
    setLoadingStatus(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/v1/auth/google/status");
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error || "Failed to check Google Sheets connection.");
      }
      if (json.data) {
        setConnState(json.data);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to check Google Sheets connection status.");
    } finally {
      setLoadingStatus(false);
    }
  };

  const handleOpenPicker = async () => {
    if (!connState?.pickerConfigured) return;
    setPickingSheet(true);
    setErrorMsg(null);
    try {
      const tokenRes = await fetch("/api/v1/integrations/google-sheets/picker-token");
      const tokenJson = await tokenRes.json();
      if (!tokenRes.ok || !tokenJson.data?.accessToken) {
        throw new Error(tokenJson?.error || "Could not initialize Google Picker.");
      }
      const { accessToken, pickerApiKey, cloudProjectNumber } = tokenJson.data;
      await loadGooglePickerScript();
      const googlePicker = window.google?.picker;
      if (!googlePicker) {
        throw new Error("Google Picker library failed to load.");
      }

      const docsView = new googlePicker.DocsView(googlePicker.ViewId.SPREADSHEETS)
        .setIncludeFolders(true)
        .setSelectFolderEnabled(false);

      const picker = new googlePicker.PickerBuilder()
        .addView(docsView)
        .setOAuthToken(accessToken)
        .setDeveloperKey(pickerApiKey)
        .setAppId(cloudProjectNumber)
        .setCallback((data: any) => {
          if (data.action === googlePicker.Action.PICKED && data.docs?.[0]) {
            const doc = data.docs[0];
            setSelectedSheetId(doc.id);
            setSelectedSheetName(doc.name || "");
            setCustomUrlOrId(doc.url || doc.id);
            handleReadSheet(doc.id, undefined, doc.name);
          }
          if (data.action === googlePicker.Action.PICKED || data.action === googlePicker.Action.CANCEL) {
            setPickingSheet(false);
          }
        })
        .build();

      picker.setVisible(true);
    } catch (err: any) {
      setErrorMsg(err?.message || "Unable to open Google Picker.");
      setPickingSheet(false);
    }
  };

  const handleReadSheet = async (targetId: string, tabName?: string, explicitName?: string) => {
    if (!targetId) {
      setErrorMsg("Please select a spreadsheet with Google Picker or paste its Google Sheet URL/ID.");
      return;
    }

    setReadingSheet(true);
    setErrorMsg(null);

    try {
      const res = await fetch("/api/v1/integrations/google-sheets/read", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          spreadsheetIdOrUrl: targetId,
          sheetName: tabName,
          maxRows: 500,
        }),
      });

      const json = await res.json();
      if (!res.ok) {
        if (json?.needsReconnect) {
          setConnState((prev) =>
            prev ? { ...prev, sheetsReady: false, needsReconnect: true, reason: json.error } : prev
          );
        }
        throw new Error(json.error || "Failed to read Google Sheet.");
      }

      const title = explicitName || selectedSheetName || `Google Sheet ${targetId.slice(0, 8)}`;
      setSelectedSheetId(json.data.spreadsheetId || targetId);
      setSheetTitle(title);

      setTabs(json.data.sheets || []);
      setActiveTab(json.data.activeSheet || "");
      setHeaders(json.data.headers || []);
      setRows(json.data.rows || []);

      const guessed = autoDetectMapping(json.data.headers || []);
      setMapping(guessed);

      if (guessed.email && json.data.rows?.length > 0) {
        triggerValidation(json.data.rows, guessed, title, json.data.spreadsheetId);
      }
    } catch (err: any) {
      setErrorMsg(err.message || "Could not read sheet data.");
    } finally {
      setReadingSheet(false);
    }
  };

  const triggerValidation = async (
    targetRows: Array<Record<string, string>>,
    currentMapping: ColumnMappingState,
    title: string,
    spreadsheetId: string
  ) => {
    if (!currentMapping.email) {
      setErrorMsg("Please select which column contains the Email address.");
      return;
    }

    setValidating(true);
    setErrorMsg(null);

    try {
      const res = await fetch("/api/v1/outreach/recipients/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: "sheet",
          rawRows: targetRows,
          mapping: currentMapping,
        }),
      });

      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Failed to validate sheet recipients.");
      }

      onValidated({
        recipients: json.data.validRecipients,
        summary: json.data.summary,
        preview: json.data.preview,
        sheetTitle: title,
        spreadsheetId,
      });
    } catch (err: any) {
      setErrorMsg(err.message || "Error validating leads.");
    } finally {
      setValidating(false);
    }
  };

  if (loadingStatus) {
    return (
      <div className="p-8 rounded-2xl bg-surface/30 border border-border text-center text-xs text-muted flex items-center justify-center gap-2">
        <RefreshCw className="w-4 h-4 animate-spin text-brand" />
        Checking Google Sheets connection...
      </div>
    );
  }

  if (!connState?.sheetsReady) {
    const connectTitle = connState?.needsReconnect
      ? "Google Sheets Needs Reconnection"
      : connState?.connected && !connState.hasSheetsScope
      ? "Google Sheets Permission Missing"
      : "Google Sheets Not Connected";

    return (
      <div className="p-8 rounded-2xl bg-surface/40 border border-border text-center space-y-3">
        <div className="w-12 h-12 mx-auto rounded-2xl bg-brand/10 text-brand flex items-center justify-center">
          <FileSpreadsheet className="w-6 h-6" />
        </div>
        <h4 className="text-sm font-semibold">{connectTitle}</h4>
        <p className="text-xs text-muted max-w-md mx-auto">
          {connState?.reason ||
            "Connect Google Sheets (drive.file permission) to select spreadsheets via Google Picker or paste a sheet created by Lead Reach AI."}
        </p>
        <p className="text-[11px] text-text-subtle max-w-md mx-auto">
          Google sign-in is used only for Google Sheets import &amp; export — never for email mailboxes.
        </p>
        {errorMsg && (
          <div className="max-w-md mx-auto p-2.5 rounded-lg bg-danger/10 border border-danger/30 text-xs text-danger">
            {errorMsg}
          </div>
        )}
        <div className="pt-2 flex flex-wrap items-center justify-center gap-2">
          <a
            href="/api/v1/auth/google/start?state=outreach_sheets&returnTo=%2Fapp%2Foutreach%2Fnew"
            className="btn btn-primary text-xs inline-flex items-center gap-2"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            {connState?.needsReconnect || connState?.connected
              ? "Reconnect Google Sheets"
              : "Connect Google Sheets"}
          </a>
          <a
            href="/app/settings/integrations"
            className="btn btn-secondary text-xs inline-flex items-center gap-1.5"
          >
            Open Integrations Settings
          </a>
        </div>
      </div>
    );
  }

  const activeTargetId = customUrlOrId.trim() || selectedSheetId;

  return (
    <div className="space-y-4">
      {/* Connected Header */}
      <div className="p-4 rounded-2xl bg-surface/50 border border-border flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-accent-green/10 text-accent-green flex items-center justify-center">
            <FileSpreadsheet className="w-5 h-5" />
          </div>
          <div>
            <div className="text-xs font-semibold flex items-center gap-1.5">
              <span>Google Sheets Connected</span>
              <span className="badge text-[10px] border-accent-green/40 text-accent-green">Active</span>
            </div>
            <div className="text-[11px] text-muted">
              {connState.email || "Google Account"} • Scoped via Google Picker (`drive.file`)
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={fetchConnectionState}
          className="btn btn-ghost text-xs text-muted hover:text-foreground"
        >
          <RefreshCw className="w-3.5 h-3.5 mr-1" /> Refresh Status
        </button>
      </div>

      {errorMsg && (
        <div className="p-3 rounded-xl bg-danger/10 border border-danger/30 text-xs text-danger flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Sheet Picker & Direct URL */}
      <div className="border border-border/80 rounded-2xl p-4 bg-surface/40 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="text-xs font-semibold text-foreground">Select Spreadsheet</label>
          {connState.pickerConfigured ? (
            <button
              type="button"
              disabled={pickingSheet}
              onClick={handleOpenPicker}
              className="btn btn-secondary text-xs inline-flex items-center gap-1.5"
            >
              <Link2 className="w-3.5 h-3.5" />
              {pickingSheet ? "Opening Google Picker..." : "Pick Sheet from Google Drive"}
            </button>
          ) : (
            <span className="text-[11px] text-amber-400">
              Google Picker not configured (`NEXT_PUBLIC_GOOGLE_PICKER_API_KEY` / project number missing)
            </span>
          )}
        </div>

        <div className="flex gap-2">
          <input
            type="text"
            value={customUrlOrId}
            onChange={(e) => setCustomUrlOrId(e.target.value)}
            placeholder="Pick a spreadsheet above or paste Google Sheet URL / ID..."
            className="input flex-1 text-xs"
          />
          <button
            type="button"
            disabled={readingSheet || !activeTargetId}
            onClick={() => handleReadSheet(activeTargetId)}
            className="btn btn-primary text-xs"
          >
            {readingSheet ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : "Load Sheet"}
          </button>
        </div>

        {/* Tab Selector if multiple tabs */}
        {tabs.length > 1 && (
          <div className="flex items-center gap-2 pt-2">
            <span className="text-xs text-muted">Sheet Tab:</span>
            <div className="flex flex-wrap gap-1.5">
              {tabs.map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => {
                    setActiveTab(tab);
                    handleReadSheet(activeTargetId, tab);
                  }}
                  className={`btn text-[11px] py-1 px-2.5 ${
                    activeTab === tab ? "btn-primary" : "btn-ghost"
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Visual Column Mapper */}
      {headers.length > 0 && (
        <div className="border border-border/80 rounded-2xl p-4 bg-surface/40 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h4 className="text-xs font-semibold text-foreground">
                Map Columns for: <span className="text-brand">{sheetTitle}</span>
              </h4>
              <p className="text-[11px] text-muted">
                {rows.length} rows loaded. Confirm which columns correspond to recipient fields.
              </p>
            </div>
            <button
              type="button"
              disabled={validating || isProcessing || !mapping.email}
              onClick={() =>
                triggerValidation(
                  rows,
                  mapping,
                  sheetTitle,
                  activeTargetId
                )
              }
              className="btn btn-primary text-xs"
            >
              {validating ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 mr-1 animate-spin" /> Validating...
                </>
              ) : (
                <>
                  <Check className="w-3.5 h-3.5 mr-1" /> Re-apply Mapping
                </>
              )}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 pt-2">
            <div>
              <label className="text-[11px] font-semibold text-muted block mb-1">
                Email Address <span className="text-danger">*</span>
              </label>
              <select
                value={mapping.email}
                onChange={(e) => {
                  const updated = { ...mapping, email: e.target.value };
                  setMapping(updated);
                  if (e.target.value) {
                    triggerValidation(
                      rows,
                      updated,
                      sheetTitle,
                      activeTargetId
                    );
                  }
                }}
                className={`input w-full text-xs ${!mapping.email ? "border-danger/60" : ""}`}
              >
                <option value="">-- Select Column --</option>
                {headers.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] font-semibold text-muted block mb-1">First Name / Name</label>
              <select
                value={mapping.first_name}
                onChange={(e) => {
                  const updated = { ...mapping, first_name: e.target.value };
                  setMapping(updated);
                  triggerValidation(
                    rows,
                    updated,
                    sheetTitle,
                    activeTargetId
                  );
                }}
                className="input w-full text-xs"
              >
                <option value="">-- None / Optional --</option>
                {headers.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] font-semibold text-muted block mb-1">Last Name</label>
              <select
                value={mapping.last_name}
                onChange={(e) => {
                  const updated = { ...mapping, last_name: e.target.value };
                  setMapping(updated);
                  triggerValidation(
                    rows,
                    updated,
                    sheetTitle,
                    activeTargetId
                  );
                }}
                className="input w-full text-xs"
              >
                <option value="">-- None / Optional --</option>
                {headers.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] font-semibold text-muted block mb-1">Company Name</label>
              <select
                value={mapping.company}
                onChange={(e) => {
                  const updated = { ...mapping, company: e.target.value };
                  setMapping(updated);
                  triggerValidation(
                    rows,
                    updated,
                    sheetTitle,
                    activeTargetId
                  );
                }}
                className="input w-full text-xs"
              >
                <option value="">-- None / Optional --</option>
                {headers.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] font-semibold text-muted block mb-1">Website URL</label>
              <select
                value={mapping.website}
                onChange={(e) => {
                  const updated = { ...mapping, website: e.target.value };
                  setMapping(updated);
                  triggerValidation(
                    rows,
                    updated,
                    sheetTitle,
                    activeTargetId
                  );
                }}
                className="input w-full text-xs"
              >
                <option value="">-- None / Optional --</option>
                {headers.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] font-semibold text-muted block mb-1">Job Title</label>
              <select
                value={mapping.job_title}
                onChange={(e) => {
                  const updated = { ...mapping, job_title: e.target.value };
                  setMapping(updated);
                  triggerValidation(
                    rows,
                    updated,
                    sheetTitle,
                    activeTargetId
                  );
                }}
                className="input w-full text-xs"
              >
                <option value="">-- None / Optional --</option>
                {headers.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
