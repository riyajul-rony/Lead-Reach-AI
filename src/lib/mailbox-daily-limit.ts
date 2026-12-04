export type AdaptiveAccountPlanType = "free_gmail" | "workspace_trial" | "workspace_paid";
export type AdaptiveWorkspaceTier = "trial" | "paid";
export type AdaptiveAgeTier = "under_30d" | "30_to_89d" | "90_to_364d" | "365d_plus";

export interface AdaptiveLimitConfigLike {
  planCeilings: Record<AdaptiveAccountPlanType, number>;
  providerOfficialLimits: Record<AdaptiveAccountPlanType, number>;
  ageTierStartLimits: Record<AdaptiveAgeTier, number>;
  warmupBonus: number;
  warmupRequiredDays: number;
  weeklyIncrement: number;
  floorLimit: number;
  systemMaxDailyLimit: number;
  safetyOfficialLimitFraction: number;
}

export const DEFAULT_ADAPTIVE_LIMIT_CONFIG: AdaptiveLimitConfigLike = {
  planCeilings: {
    free_gmail: 50,
    workspace_trial: 50,
    workspace_paid: 100,
  },
  providerOfficialLimits: {
    free_gmail: 500,
    workspace_trial: 500,
    workspace_paid: 2000,
  },
  ageTierStartLimits: {
    under_30d: 10,
    "30_to_89d": 20,
    "90_to_364d": 30,
    "365d_plus": 40,
  },
  warmupBonus: 10,
  warmupRequiredDays: 14,
  weeklyIncrement: 10,
  floorLimit: 5,
  systemMaxDailyLimit: 150,
  safetyOfficialLimitFraction: 0.5,
};

export interface AgeTierInfo {
  tier: AdaptiveAgeTier;
  label: string;
}

export function getMailboxAgeTier(detectedAgeDays?: number | null): AgeTierInfo {
  if (detectedAgeDays == null || !Number.isFinite(detectedAgeDays) || detectedAgeDays < 30) {
    return { tier: "under_30d", label: "< 30 days" };
  }
  if (detectedAgeDays <= 89) {
    return { tier: "30_to_89d", label: "30–89 days" };
  }
  if (detectedAgeDays <= 364) {
    return { tier: "90_to_364d", label: "90–364 days" };
  }
  return { tier: "365d_plus", label: "365+ days" };
}

export function normalizeMailboxPlanType(
  rawType?: string | null,
  fromEmail?: string | null,
  workspaceTier?: string | null
): AdaptiveAccountPlanType {
  const domain = (fromEmail || "").split("@")[1]?.toLowerCase().trim() || "";
  if (domain === "gmail.com" || domain === "googlemail.com") {
    return "free_gmail";
  }
  if (rawType === "free_gmail") {
    return "free_gmail";
  }
  if (rawType === "workspace_trial" || rawType === "workspace_paid") {
    if (workspaceTier === "paid") return "workspace_paid";
    if (workspaceTier === "trial") return "workspace_trial";
    return rawType;
  }
  return workspaceTier === "paid" ? "workspace_paid" : "workspace_trial";
}

export function calculateMailboxStartLimit(params: {
  planType: AdaptiveAccountPlanType;
  detectedAgeDays?: number | null;
  hasWarmupBonus: boolean;
  config?: AdaptiveLimitConfigLike;
}): number {
  const cfg = params.config || DEFAULT_ADAPTIVE_LIMIT_CONFIG;
  const ceiling = cfg.planCeilings[params.planType];
  const ageTier = getMailboxAgeTier(params.detectedAgeDays).tier;
  const baseStart = cfg.ageTierStartLimits[ageTier];
  const withWarmup = baseStart + (params.hasWarmupBonus ? cfg.warmupBonus : 0);
  return Math.max(cfg.floorLimit, Math.min(ceiling, withWarmup));
}

export interface MailboxLimitInput {
  from_email?: string | null;
  account_type?: string | null;
  workspace_tier?: string | null;
  detected_age_days?: number | null;
  ramp_started_at?: Date | string | null;
  start_limit_snapshot?: number | null;
  healthy_weeks_completed?: number | null;
  user_daily_limit?: number | null;
  admin_daily_limit_override?: number | null;
  daily_limit?: number | null;
  warmup_enabled?: boolean | null;
  warmup_day?: number | null;
  warmup_start_limit?: number | null;
  warmup_daily_increment?: number | null;
  warmup_max_limit?: number | null;
  warmupToday?: number | null;
  adaptive_limit?: {
    accountType?: string | null;
    detectedAgeDays?: number | null;
    hasWarmupBonus?: boolean | null;
    startLimit?: number | null;
    planCeiling?: number | null;
    warmupToday?: number | null;
    userDailyLimit?: number | null;
    adminDailyLimitOverride?: number | null;
  } | null;
}

export interface EffectiveDailyLimitOptions {
  hasWarmupBonus?: boolean;
  warmupSentToday?: number;
  applySafetyOfficialCap?: boolean;
  config?: AdaptiveLimitConfigLike;
}

export interface EffectiveDailyLimitExplanation {
  planType: AdaptiveAccountPlanType;
  planCeiling: number;
  hardCap: number;
  ageTier: AdaptiveAgeTier;
  ageTierLabel: string;
  startLimit: number;
  rampLimit: number;
  automaticCap: number;
  allowedCap: number;
  userSetting: number | null;
  baseEffectiveLimit: number;
  effectiveLimit: number;
  isNewAccount: boolean;
  wasCapped: boolean;
  reason: string | null;
  summaryText: string | null;
  isLegacyWarmupOnly: boolean;
}

/**
 * Computes both the single authoritative effective daily sending limit for a mailbox
 * and a clear user-facing explanation of any active age, plan, or Gmail cap.
 *
 * Used identically across: Email Accounts cards, Account Settings slider,
 * Outreach Wizard, Review step, Warm-up cards, and the sending scheduler.
 */
export function explainEffectiveDailyLimit(
  mailbox: MailboxLimitInput | null | undefined,
  opts?: EffectiveDailyLimitOptions
): EffectiveDailyLimitExplanation {
  const cfg = opts?.config || DEFAULT_ADAPTIVE_LIMIT_CONFIG;
  const safeMailbox: MailboxLimitInput = mailbox || {};

  const planType = normalizeMailboxPlanType(
    safeMailbox.account_type ?? safeMailbox.adaptive_limit?.accountType,
    safeMailbox.from_email,
    safeMailbox.workspace_tier
  );
  const planCeiling = cfg.planCeilings[planType];
  const detectedAgeDays =
    safeMailbox.detected_age_days ?? safeMailbox.adaptive_limit?.detectedAgeDays ?? null;
  const ageInfo = getMailboxAgeTier(detectedAgeDays);

  const rawUserCap =
    safeMailbox.user_daily_limit ?? safeMailbox.adaptive_limit?.userDailyLimit ?? null;
  const rawAdminOverride =
    safeMailbox.admin_daily_limit_override ??
    safeMailbox.adaptive_limit?.adminDailyLimitOverride ??
    null;
  const rawDailySetting =
    safeMailbox.daily_limit != null && Number.isFinite(Number(safeMailbox.daily_limit))
      ? Math.floor(Number(safeMailbox.daily_limit))
      : null;

  const userSetting =
    rawUserCap != null && Number.isFinite(Number(rawUserCap))
      ? Math.floor(Number(rawUserCap))
      : rawDailySetting;

  // Free Gmail is ALWAYS hard-capped at 50/day regardless of admin override or settings.
  const effectiveAdminOverride =
    planType !== "free_gmail" &&
    rawAdminOverride != null &&
    Number.isFinite(Number(rawAdminOverride))
      ? Math.max(
          cfg.floorLimit,
          Math.min(cfg.systemMaxDailyLimit, Math.floor(Number(rawAdminOverride)))
        )
      : null;

  const hasPhase6Signals =
    safeMailbox.account_type != null ||
    safeMailbox.detected_age_days != null ||
    safeMailbox.ramp_started_at != null ||
    safeMailbox.start_limit_snapshot != null ||
    rawUserCap != null ||
    rawAdminOverride != null ||
    safeMailbox.adaptive_limit != null;

  if (
    !hasPhase6Signals &&
    safeMailbox.warmup_enabled &&
    safeMailbox.warmup_start_limit != null &&
    safeMailbox.warmup_start_limit > 0
  ) {
    const day = Math.max(1, safeMailbox.warmup_day || 1);
    const start = safeMailbox.warmup_start_limit;
    const inc = safeMailbox.warmup_daily_increment || 5;
    const max = safeMailbox.warmup_max_limit || 50;
    const gmailBound =
      planType === "free_gmail" ? cfg.planCeilings.free_gmail : Number.POSITIVE_INFINITY;
    const legacyCap = Math.min(
      rawDailySetting ?? max,
      start + (day - 1) * inc,
      max,
      gmailBound
    );
    const wasCapped = userSetting != null && userSetting > legacyCap;
    const reason = wasCapped ? "the account is warming up" : null;
    return {
      planType,
      planCeiling,
      hardCap: planType === "free_gmail" ? cfg.planCeilings.free_gmail : max,
      ageTier: ageInfo.tier,
      ageTierLabel: ageInfo.label,
      startLimit: start,
      rampLimit: legacyCap,
      automaticCap: legacyCap,
      allowedCap: legacyCap,
      userSetting,
      baseEffectiveLimit: legacyCap,
      effectiveLimit: legacyCap,
      isNewAccount: true,
      wasCapped,
      reason,
      summaryText:
        wasCapped && reason
          ? `Your setting ${userSetting}, effective today ${legacyCap} because ${reason}`
          : null,
      isLegacyWarmupOnly: true,
    };
  }

  const hasWarmupBonus = Boolean(
    opts?.hasWarmupBonus ?? safeMailbox.adaptive_limit?.hasWarmupBonus ?? false
  );
  const computedStart = calculateMailboxStartLimit({
    planType,
    detectedAgeDays,
    hasWarmupBonus,
    config: cfg,
  });

  const startLimit =
    safeMailbox.ramp_started_at && safeMailbox.start_limit_snapshot != null
      ? Math.max(cfg.floorLimit, Math.min(planCeiling, safeMailbox.start_limit_snapshot))
      : computedStart;

  const healthyWeeks = Math.max(0, safeMailbox.healthy_weeks_completed || 0);
  const rampLimit = startLimit + cfg.weeklyIncrement * healthyWeeks;
  const automaticCap = Math.min(planCeiling, rampLimit);

  const hardCap =
    effectiveAdminOverride != null ? cfg.systemMaxDailyLimit : planCeiling;

  const allowedCap =
    effectiveAdminOverride != null ? effectiveAdminOverride : automaticCap;

  const baseEffectiveLimit =
    rawUserCap != null && Number.isFinite(Number(rawUserCap))
      ? Math.max(cfg.floorLimit, Math.min(allowedCap, Math.floor(Number(rawUserCap))))
      : allowedCap;

  const warmupTodayRaw =
    opts?.warmupSentToday ??
    safeMailbox.warmupToday ??
    safeMailbox.adaptive_limit?.warmupToday ??
    0;
  const warmupToday = Number.isFinite(Number(warmupTodayRaw))
    ? Math.max(0, Math.floor(Number(warmupTodayRaw)))
    : 0;

  let effectiveLimit = baseEffectiveLimit;
  let warmupSafetyReduced = false;
  if (opts?.applySafetyOfficialCap !== false && warmupToday > 0) {
    const officialLimit = cfg.providerOfficialLimits[planType];
    const maxCombined50 = Math.floor(officialLimit * cfg.safetyOfficialLimitFraction);
    const remaining50PctCap = Math.max(0, maxCombined50 - warmupToday);
    if (remaining50PctCap < effectiveLimit) {
      effectiveLimit = remaining50PctCap;
      warmupSafetyReduced = true;
    }
  }

  const isNewAccount =
    detectedAgeDays == null ||
    !Number.isFinite(detectedAgeDays) ||
    detectedAgeDays < 30 ||
    (automaticCap < planCeiling && healthyWeeks === 0);

  const wasCapped = userSetting != null && userSetting > effectiveLimit;
  let reason: string | null = null;
  if (wasCapped) {
    if (warmupSafetyReduced) {
      reason = "warm-up sends used part of today's provider safety allowance";
    } else if (isNewAccount) {
      reason = "the account is new";
    } else if (automaticCap < planCeiling) {
      reason = "the account is ramping up safely";
    } else if (planType === "free_gmail") {
      reason = "Gmail accounts have a hard cap of 50/day";
    } else if (planType === "workspace_trial") {
      reason = "Workspace Trial accounts are capped at 50/day";
    } else {
      reason = `this account type is capped at ${allowedCap}/day`;
    }
  }

  const summaryText =
    wasCapped && reason
      ? `Your setting ${userSetting}, effective today ${effectiveLimit} because ${reason}`
      : null;

  return {
    planType,
    planCeiling,
    hardCap,
    ageTier: ageInfo.tier,
    ageTierLabel: ageInfo.label,
    startLimit,
    rampLimit,
    automaticCap,
    allowedCap,
    userSetting,
    baseEffectiveLimit,
    effectiveLimit,
    isNewAccount,
    wasCapped,
    reason,
    summaryText,
    isLegacyWarmupOnly: false,
  };
}

/**
 * Returns the single real daily limit for a mailbox, unifying user setting,
 * automatic age/type ramp cap, and the 50/day hard cap for Free Gmail.
 */
export function effectiveDailyLimit(
  mailbox: MailboxLimitInput | null | undefined,
  opts?: EffectiveDailyLimitOptions
): number {
  return explainEffectiveDailyLimit(mailbox, opts).effectiveLimit;
}
