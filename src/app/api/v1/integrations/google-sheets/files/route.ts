import { NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import {
  getGoogleConnectionStatus,
  getGooglePickerConfig,
} from "@/server/integrations/google-sheets";

export async function GET() {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const [connStatus, picker] = await Promise.all([
    getGoogleConnectionStatus(session.user.id),
    Promise.resolve(getGooglePickerConfig()),
  ]);

  return NextResponse.json({
    data: {
      ...connStatus,
      pickerConfigured: picker.configured,
      files: [],
    },
  });
}
