/**
 * Central filter helper ensuring all active campaign list, scheduler,
 * follow-up dispatcher, and analytics queries exclude soft-deleted campaigns.
 */
export function activeCampaignWhere<T extends Record<string, any>>(
  extra?: T
): T & { deleted_at: null } {
  return {
    ...(extra ?? ({} as T)),
    deleted_at: null,
  };
}
