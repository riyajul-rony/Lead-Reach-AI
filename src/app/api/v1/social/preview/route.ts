import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { db, scoped } from "@/server/db";
import { decrypt } from "@/server/crypto";
import { getUserApiKey } from "@/server/api-keys/service";
import { getConfig } from "@/server/config";
import { generateSocialPost } from "@/server/ai/social-generator";
import { assertTrialActive, isTrialExpiredError } from "@/server/billing/trial";
import { trialExpiredJsonResponse } from "@/server/billing/trial-response";

export async function POST(req: NextRequest) {
  const session = await getSessionUser();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    await assertTrialActive(session.user.id);
  } catch (err) {
    if (isTrialExpiredError(err)) {
      return trialExpiredJsonResponse(err);
    }
    throw err;
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const {
    business_name,
    business_category,
    business_description,
    target_audience,
    brand_voice,
    prompt,
    image_style,
    caption_length,
    emojis,
    hashtags_count,
    cta_text,
    openai_key_id,
  } = body;

  // Retrieve user's selected or personal OpenAI key
  let rawApiKey: string | undefined;

  if (openai_key_id) {
    const keyRec = await db.api_keys.findFirst({
      where: scoped(session.user.id, { id: openai_key_id }),
    });
    if (keyRec) {
      rawApiKey = decrypt(keyRec.key_enc);
    }
  }

  if (!rawApiKey) {
    rawApiKey =
      (await getUserApiKey(session.user.id, "openai")) ||
      (await getConfig("OPENAI_API_KEY").catch(() => null))?.trim() ||
      process.env.OPENAI_API_KEY?.trim() ||
      undefined;
  }

  if (!rawApiKey) {
    // No OpenAI API key configured: return an explicit non-AI sample preview (never fake stock AI imagery)
    return NextResponse.json({
      data: {
        isAiConfigured: false,
        previewMode: "sample",
        caption: `Transform your ${business_category || "business"} today!\n\n${prompt || "Share an update with your audience."}\n\n${cta_text || "Learn more by reaching out today."}`,
        hashtags: ["#BusinessUpdate", "#SmallBusiness", "#Marketing"],
        imagePrompt: `${business_category || "Business"} visual style: ${image_style || "Photorealistic"}`,
      },
    });
  }

  try {
    const generated = await generateSocialPost({
      apiKey: rawApiKey,
      businessName: business_name,
      businessCategory: business_category,
      businessDescription: business_description,
      targetAudience: target_audience,
      brandVoice: brand_voice,
      prompt,
      imageStyle: image_style,
      captionLength: caption_length || "medium",
      includeEmojis: emojis ?? true,
      hashtagsCount: Number(hashtags_count) || 5,
      ctaText: cta_text,
    });

    return NextResponse.json({
      data: {
        ...generated,
        isAiConfigured: true,
        previewMode: "ai",
      },
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Failed to generate preview" }, { status: 500 });
  }
}
