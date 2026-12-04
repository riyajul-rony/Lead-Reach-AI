import { cookies } from "next/headers";
import { db } from "@/server/db";
import { getConfig, getAppUrl } from "@/server/config";
import { encrypt, decrypt } from "@/server/crypto";
import { logger } from "@/server/logger";

const COOKIE_NAME = "leadreach_google_conn";
const DEV_KEY_B64 = Buffer.alloc(32, "leadreach-dev-google-sheets").toString("base64");

function encKey(): string | undefined {
  if (process.env.APP_ENCRYPTION_KEY) return undefined;
  return process.env.NODE_ENV !== "production" ? DEV_KEY_B64 : undefined;
}

export const GOOGLE_SHEETS_SCOPES = [
  "openid",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
  "https://www.googleapis.com/auth/drive.file",
] as const;

export function hasGrantedSheetsScope(scopes: string[] | undefined | null): boolean {
  if (!Array.isArray(scopes)) return false;
  return scopes.some(
    (s) =>
      s.includes("drive.file") ||
      s.includes("spreadsheets") ||
      s.includes("drive.readonly") ||
      s === "https://www.googleapis.com/auth/drive"
  );
}

export function getGooglePickerConfig() {
  const apiKey = (process.env.NEXT_PUBLIC_GOOGLE_PICKER_API_KEY || "").trim();
  const projectNumber = (
    process.env.NEXT_PUBLIC_GOOGLE_CLOUD_PROJECT_NUMBER ||
    process.env.GOOGLE_CLOUD_PROJECT_NUMBER ||
    ""
  ).trim();
  return {
    configured: Boolean(apiKey && projectNumber),
    apiKey: apiKey || null,
    projectNumber: projectNumber || null,
  };
}

export type GoogleConnectionInfo = {
  connected: boolean;
  sheetsReady: boolean;
  email?: string;
  hasSheetsScope: boolean;
  needsReconnect: boolean;
  reason?: string;
  purposeNote: string;
  clientConfigured: boolean;
  pickerConfigured: boolean;
};

export async function getGoogleClientCredentials() {
  const clientId = (await getConfig("GOOGLE_CLIENT_ID")) || process.env.GOOGLE_CLIENT_ID;
  const clientSecret = (await getConfig("GOOGLE_CLIENT_SECRET")) || process.env.GOOGLE_CLIENT_SECRET;
  const appUrl = await getAppUrl();
  const redirectUri = `${appUrl}/api/v1/auth/google/callback`;

  return {
    clientId: clientId?.trim() || "",
    clientSecret: clientSecret?.trim() || "",
    redirectUri,
    configured: Boolean(clientId && clientSecret),
  };
}

export async function getGoogleAuthUrl(state?: string): Promise<{ url?: string; error?: string }> {
  const creds = await getGoogleClientCredentials();
  if (!creds.configured) {
    return {
      error:
        "Google OAuth credentials (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET) are not configured in .env or settings.",
    };
  }

  const scopes = GOOGLE_SHEETS_SCOPES.join(" ");

  const params = new URLSearchParams({
    client_id: creds.clientId,
    redirect_uri: creds.redirectUri,
    response_type: "code",
    scope: scopes,
    access_type: "offline",
    prompt: "consent",
    state: state || "leads_export",
  });

  return { url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}` };
}

export async function exchangeGoogleCode(code: string) {
  const creds = await getGoogleClientCredentials();
  if (!creds.configured) throw new Error("Google credentials not configured");

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      redirect_uri: creds.redirectUri,
      grant_type: "authorization_code",
    }),
  });

  const tokens = await tokenRes.json();
  if (!tokenRes.ok || !tokens.access_token) {
    throw new Error(tokens.error_description || tokens.error || "Failed to exchange Google OAuth code");
  }

  // Fetch user profile info
  const userRes = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });
  const profile = await userRes.json();

  if (!profile.email || profile.verified_email !== true) {
    throw new Error("Google account email is missing or not verified");
  }

  return {
    accessToken: tokens.access_token as string,
    refreshToken: tokens.refresh_token as string | undefined,
    expiresIn: (tokens.expires_in as number) || 3600,
    scope: (tokens.scope as string) || "",
    email: (profile.email as string).toLowerCase().trim(),
    name: profile.name as string | undefined,
  };
}

export async function saveGoogleConnection(
  userId: string,
  data: {
    accessToken: string;
    refreshToken?: string;
    expiresIn: number;
    scope: string;
    email: string;
  }
) {
  const expiresAt = new Date(Date.now() + data.expiresIn * 1000);
  const scopesList = data.scope.split(/\s+/).filter(Boolean);

  // Persist strictly per-user in google_connections DB table (no shared cookie fallback).
  // Preserve existing granted scopes if a token refresh response omits `scope`.
  await db.google_connections.upsert({
    where: { user_id_google_email: { user_id: userId, google_email: data.email } },
    create: {
      user_id: userId,
      google_email: data.email,
      access_token_enc: encrypt(data.accessToken, encKey()),
      refresh_token_enc: data.refreshToken ? encrypt(data.refreshToken, encKey()) : null,
      expires_at: expiresAt,
      scopes: scopesList,
      status: "active",
    },
    update: {
      access_token_enc: encrypt(data.accessToken, encKey()),
      refresh_token_enc: data.refreshToken ? encrypt(data.refreshToken, encKey()) : undefined,
      expires_at: expiresAt,
      scopes: scopesList.length > 0 ? scopesList : undefined,
      status: "active",
    },
  });
}

const SHEETS_PURPOSE_NOTE =
  "Google sign-in is used only for Google Sheets import & export — never for email mailboxes.";

export async function getGoogleConnectionStatus(userId: string): Promise<GoogleConnectionInfo> {
  const creds = await getGoogleClientCredentials();
  const picker = getGooglePickerConfig();

  // Try DB
  try {
    const row = await db.google_connections.findFirst({
      where: { user_id: userId },
      orderBy: { created_at: "desc" },
    });
    if (row) {
      const hasSheets = hasGrantedSheetsScope(row.scopes);
      if (row.status === "needs_reconnect") {
        return {
          connected: false,
          sheetsReady: false,
          email: row.google_email,
          hasSheetsScope: hasSheets,
          needsReconnect: true,
          reason: "Google Sheets authorization expired or was revoked. Reconnect to grant drive.file access.",
          purposeNote: SHEETS_PURPOSE_NOTE,
          clientConfigured: creds.configured,
          pickerConfigured: picker.configured,
        };
      }

      const expiredWithoutRefresh = Boolean(
        row.expires_at &&
          new Date(row.expires_at).getTime() <= Date.now() &&
          !row.refresh_token_enc
      );
      if (expiredWithoutRefresh) {
        return {
          connected: false,
          sheetsReady: false,
          email: row.google_email,
          hasSheetsScope: hasSheets,
          needsReconnect: true,
          reason: "Google Sheets session expired without a refresh token. Reconnect Google Sheets.",
          purposeNote: SHEETS_PURPOSE_NOTE,
          clientConfigured: creds.configured,
          pickerConfigured: picker.configured,
        };
      }

      if (!hasSheets) {
        return {
          connected: true,
          sheetsReady: false,
          email: row.google_email,
          hasSheetsScope: false,
          needsReconnect: false,
          reason:
            "Google account is signed in, but Google Sheets (drive.file) permission has not been granted yet.",
          purposeNote: SHEETS_PURPOSE_NOTE,
          clientConfigured: creds.configured,
          pickerConfigured: picker.configured,
        };
      }

      return {
        connected: true,
        sheetsReady: true,
        email: row.google_email,
        hasSheetsScope: true,
        needsReconnect: false,
        purposeNote: SHEETS_PURPOSE_NOTE,
        clientConfigured: creds.configured,
        pickerConfigured: picker.configured,
      };
    }
  } catch {
    // DB not ready
  }

  return {
    connected: false,
    sheetsReady: false,
    hasSheetsScope: false,
    needsReconnect: false,
    reason: "Google Sheets is not connected yet.",
    purposeNote: SHEETS_PURPOSE_NOTE,
    clientConfigured: creds.configured,
    pickerConfigured: picker.configured,
  };
}

export const getGoogleSheetsConnectionState = getGoogleConnectionStatus;

export async function getValidGoogleAccessToken(userId: string): Promise<{
  accessToken?: string;
  email?: string;
  hasSheetsScope?: boolean;
  needsReconnect?: boolean;
  reason?: string;
}> {
  let rowId: string | undefined;
  let existingScopes: string[] = [];
  let accessToken: string | undefined;
  let refreshToken: string | undefined;
  let expiresAt: Date | undefined;
  let email: string | undefined;

  // Try DB
  try {
    const row = await db.google_connections.findFirst({
      where: { user_id: userId },
      orderBy: { created_at: "desc" },
    });
    if (!row) {
      return {
        hasSheetsScope: false,
        needsReconnect: false,
        reason: "Google Sheets is not connected.",
      };
    }
    rowId = row.id;
    existingScopes = Array.isArray(row.scopes) ? row.scopes : [];
    email = row.google_email;
    const hasSheets = hasGrantedSheetsScope(existingScopes);

    if (row.status === "needs_reconnect") {
      return {
        email,
        hasSheetsScope: hasSheets,
        needsReconnect: true,
        reason: "Google Sheets authorization expired or was revoked. Please reconnect Google Sheets.",
      };
    }

    if (row.access_token_enc) {
      accessToken = decrypt(row.access_token_enc, encKey());
      refreshToken = row.refresh_token_enc ? decrypt(row.refresh_token_enc, encKey()) : undefined;
      expiresAt = row.expires_at ? new Date(row.expires_at) : undefined;
    }
  } catch {
    // DB error
  }

  if (!accessToken) {
    return {
      email,
      hasSheetsScope: hasGrantedSheetsScope(existingScopes),
      needsReconnect: false,
      reason: "Google Sheets is not connected.",
    };
  }

  const hasSheetsScope = hasGrantedSheetsScope(existingScopes);

  // Check if token expired and refresh if possible
  const isExpired = expiresAt && expiresAt.getTime() - Date.now() < 60_000;
  if (isExpired) {
    if (!refreshToken) {
      if (rowId) {
        await db.google_connections
          .update({ where: { id: rowId }, data: { status: "needs_reconnect" } })
          .catch(() => {});
      }
      return {
        email,
        hasSheetsScope,
        needsReconnect: true,
        reason: "Google access token expired and no refresh token is available. Please reconnect.",
      };
    }

    try {
      const creds = await getGoogleClientCredentials();
      const refRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: creds.clientId,
          client_secret: creds.clientSecret,
          refresh_token: refreshToken,
          grant_type: "refresh_token",
        }),
      });
      const data = await refRes.json().catch(() => ({}));
      if (refRes.ok && data.access_token) {
        accessToken = data.access_token;
        if (email) {
          const preservedScope =
            typeof data.scope === "string" && data.scope.trim().length > 0
              ? data.scope.trim()
              : existingScopes.join(" ");
          await saveGoogleConnection(userId, {
            accessToken: data.access_token,
            refreshToken: typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : refreshToken,
            expiresIn: data.expires_in || 3600,
            scope: preservedScope,
            email,
          });
        }
      } else {
        const isRevoked =
          data.error === "invalid_grant" || refRes.status === 400 || refRes.status === 401;
        if (isRevoked && rowId) {
          await db.google_connections
            .update({ where: { id: rowId }, data: { status: "needs_reconnect" } })
            .catch(() => {});
          return {
            email,
            hasSheetsScope,
            needsReconnect: true,
            reason:
              data.error_description ||
              "Google Sheets authorization expired or was revoked (invalid_grant). Please reconnect.",
          };
        }
      }
    } catch (err) {
      logger.warn({ err }, "Could not refresh Google OAuth access token");
    }
  }

  return { accessToken, email, hasSheetsScope, needsReconnect: false };
}

export async function disconnectGoogle(userId: string) {
  try {
    await db.google_connections.deleteMany({ where: { user_id: userId } });
  } catch {
    // DB error
  }

  try {
    const jar = await cookies();
    jar.delete(COOKIE_NAME);
  } catch {
    // Cookie error
  }
}

/**
 * Creates a brand new Google Spreadsheet using Google Sheets API v4
 * and populates it with headers and data rows.
 */
export async function createAndPopulateGoogleSheet({
  accessToken,
  title,
  headers,
  rows,
}: {
  accessToken: string;
  title: string;
  headers: string[];
  rows: string[][];
}): Promise<{ spreadsheetId: string; spreadsheetUrl: string }> {
  // 1. Create spreadsheet
  const createRes = await fetch("https://sheets.googleapis.com/v4/spreadsheets", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      properties: { title },
      sheets: [
        {
          properties: {
            title: "Leads",
            gridProperties: {
              frozenRowCount: 1,
            },
          },
        },
      ],
    }),
  });

  const createData = await createRes.json();
  if (!createRes.ok || !createData.spreadsheetId) {
    throw new Error(createData.error?.message || "Failed to create Google Spreadsheet");
  }

  const spreadsheetId = createData.spreadsheetId;
  const spreadsheetUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;

  // 2. Populate values
  const values = [headers, ...rows];
  const valueRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/Leads!A1?valueInputOption=USER_ENTERED`,
    {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        values,
      }),
    }
  );

  if (!valueRes.ok) {
    const err = await valueRes.json().catch(() => ({}));
    logger.warn({ err }, "Failed to write values to sheet");
  }

  // 3. Optional: apply styling to header row (bold, custom theme)
  try {
    await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        requests: [
          {
            repeatCell: {
              range: {
                sheetId: 0,
                startRowIndex: 0,
                endRowIndex: 1,
              },
              cell: {
                userEnteredFormat: {
                  backgroundColor: { red: 0.12, green: 0.16, blue: 0.24 }, // Dark slate
                  textFormat: {
                    foregroundColor: { red: 1.0, green: 1.0, blue: 1.0 },
                    bold: true,
                    fontSize: 10,
                  },
                },
              },
              fields: "userEnteredFormat(backgroundColor,textFormat)",
            },
          },
          {
            autoResizeDimensions: {
              dimensions: {
                sheetId: 0,
                dimension: "COLUMNS",
                startIndex: 0,
                endIndex: headers.length,
              },
            },
          },
        ],
      }),
    });
  } catch {
    // Non-critical styling failure
  }

  return { spreadsheetId, spreadsheetUrl };
}

/**
 * Fetches sheet tabs, headers (column names), and sample rows from a Google Sheet.
 */
export async function fetchSheetHeadersAndRows({
  accessToken,
  spreadsheetId,
  sheetName,
  maxRows = 500,
}: {
  accessToken: string;
  spreadsheetId: string;
  sheetName?: string;
  maxRows?: number;
}): Promise<{
  sheets: string[];
  activeSheet: string;
  headers: string[];
  rows: Array<Record<string, string>>;
  totalRows: number;
}> {
  // 1. Fetch metadata to discover tabs/sheets
  const metaRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=sheets.properties(sheetId,title)`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  if (!metaRes.ok) {
    const err = await metaRes.json().catch(() => ({}));
    throw new Error(err.error?.message || "Could not read Google Spreadsheet metadata. Verify permissions.");
  }

  const metaData = await metaRes.json();
  const sheets: string[] = (metaData.sheets || []).map((s: any) => s.properties?.title || "Sheet1");
  const activeSheet = sheetName && sheets.includes(sheetName) ? sheetName : (sheets[0] || "Sheet1");

  // 2. Fetch sheet values
  const safeRange = encodeURIComponent(`${activeSheet}!A1:Z${Math.min(maxRows + 1, 1000)}`);
  const valuesRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${safeRange}?valueRenderOption=FORMATTED_VALUE`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  if (!valuesRes.ok) {
    const err = await valuesRes.json().catch(() => ({}));
    throw new Error(err.error?.message || "Failed to read data from Google Sheet.");
  }

  const valuesData = await valuesRes.json();
  const rawValues: string[][] = valuesData.values || [];

  if (rawValues.length === 0) {
    return {
      sheets,
      activeSheet,
      headers: [],
      rows: [],
      totalRows: 0,
    };
  }

  // Row 0 is header
  const rawHeaders = rawValues[0] || [];
  const headers = rawHeaders.map((h, i) => (h ? String(h).trim() : `Column_${i + 1}`)).filter(Boolean);

  const rows: Array<Record<string, string>> = [];
  for (let i = 1; i < rawValues.length; i++) {
    const row = rawValues[i] || [];
    const record: Record<string, string> = {};
    let hasValue = false;
    for (let c = 0; c < headers.length; c++) {
      const val = row[c] !== undefined && row[c] !== null ? String(row[c]).trim() : "";
      if (val) hasValue = true;
      record[headers[c]] = val;
    }
    if (hasValue) {
      rows.push(record);
    }
  }

  return {
    sheets,
    activeSheet,
    headers,
    rows,
    totalRows: rows.length,
  };
}

