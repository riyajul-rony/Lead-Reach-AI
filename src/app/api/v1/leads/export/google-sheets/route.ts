import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import {
  getValidGoogleAccessToken,
  createAndPopulateGoogleSheet,
} from "@/server/integrations/google-sheets";
import { logger } from "@/server/logger";
import {
  STANDARD_EXPORT_HEADERS,
  formatLeadRowForExport,
  cleanFieldValue,
} from "@/server/providers/leads/export-helpers";

export async function POST(req: NextRequest) {
  const session = await getSessionUser();

  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { leads, title } = body || {};
  if (!Array.isArray(leads) || leads.length === 0) {
    return NextResponse.json({ error: "No leads provided to export" }, { status: 422 });
  }

  // Check Google OAuth token & Sheets scope consistently with /api/v1/auth/google/status
  const { accessToken, email, hasSheetsScope, needsReconnect, reason } = await getValidGoogleAccessToken(
    session.user.id
  );
  if (!accessToken || hasSheetsScope === false) {
    return NextResponse.json({
      ok: false,
      connected: Boolean(accessToken),
      sheetsReady: false,
      hasSheetsScope: Boolean(hasSheetsScope),
      needsReconnect: Boolean(needsReconnect),
      message:
        reason ||
        (hasSheetsScope === false
          ? "Google Sheets (drive.file) permission is missing. Please click Connect Google Sheets."
          : "Please connect Google Sheets to export leads."),
    });
  }

  const sheetTitle = title || `Lead Reach AI Leads (${new Date().toISOString().slice(0, 10)})`;
  const defaultHeaders = STANDARD_EXPORT_HEADERS;
  const defaultRows = leads.map((l: any) => formatLeadRowForExport(l).map((val) => cleanFieldValue(val)));

  const finalHeaders = Array.isArray(body.headers) && body.headers.length > 0 ? body.headers : defaultHeaders;
  const finalRows = Array.isArray(body.rows) && body.rows.length > 0 ? body.rows : defaultRows;

  try {
    const res = await createAndPopulateGoogleSheet({
      accessToken,
      title: sheetTitle,
      headers: finalHeaders,
      rows: finalRows,
    });

    return NextResponse.json({
      ok: true,
      connected: true,
      email,
      spreadsheetId: res.spreadsheetId,
      spreadsheetUrl: res.spreadsheetUrl,
      totalExported: finalRows.length,
      message: `Successfully created Google Sheet with ${finalRows.length} leads!`,
    });
  } catch (err: any) {
    logger.error({ err }, "Google Sheets creation failed");
    return NextResponse.json(
      { error: err.message || "Failed to create Google Sheet", ok: false },
      { status: 500 }
    );
  }
}
