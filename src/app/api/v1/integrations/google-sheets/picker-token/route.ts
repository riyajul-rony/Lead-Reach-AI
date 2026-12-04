import { NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import {
  getGooglePickerConfig,
  getValidGoogleAccessToken,
} from "@/server/integrations/google-sheets";

export async function GET() {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const picker = getGooglePickerConfig();
  if (!picker.configured || !picker.apiKey || !picker.projectNumber) {
    return NextResponse.json(
      {
        error:
          "Google Picker is not configured (missing NEXT_PUBLIC_GOOGLE_PICKER_API_KEY or Google Cloud project number).",
        pickerConfigured: false,
      },
      { status: 400 }
    );
  }

  const tokenRes = await getValidGoogleAccessToken(session.user.id);
  if (!tokenRes.accessToken) {
    return NextResponse.json(
      {
        error: tokenRes.reason || "Google Sheets is not connected.",
        needsReconnect: Boolean(tokenRes.needsReconnect),
        hasSheetsScope: Boolean(tokenRes.hasSheetsScope),
      },
      { status: 403 }
    );
  }

  if (tokenRes.hasSheetsScope === false) {
    return NextResponse.json(
      {
        error:
          "Google account is signed in, but Google Sheets (drive.file) permission is missing. Reconnect to grant permission.",
        needsReconnect: true,
        hasSheetsScope: false,
      },
      { status: 403 }
    );
  }

  return NextResponse.json({
    data: {
      accessToken: tokenRes.accessToken,
      pickerApiKey: picker.apiKey,
      cloudProjectNumber: picker.projectNumber,
      email: tokenRes.email,
    },
  });
}
