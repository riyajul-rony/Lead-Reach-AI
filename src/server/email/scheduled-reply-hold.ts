import { db } from "@/server/db";
import { logger } from "@/server/logger";

export type ScheduledReplyHoldEvent = "replied" | "unsubscribed" | "bounced";

const HOLD_REASONS: Record<ScheduledReplyHoldEvent, string> = {
  replied: "Held because the lead sent a new reply before the scheduled send time.",
  unsubscribed: "Held because the lead unsubscribed before the scheduled send time.",
  bounced: "Held because the lead's address bounced before the scheduled send time.",
};

const NOTIF_TITLES: Record<ScheduledReplyHoldEvent, string> = {
  replied: "Scheduled reply held — new message from lead",
  unsubscribed: "Scheduled reply held — lead unsubscribed",
  bounced: "Scheduled reply held — lead bounced",
};

/**
 * Transitions all pending 'scheduled' replies for a lead/recipient in the workspace to 'held'
 * and creates a user notification so the user can review before sending.
 */
export async function holdScheduledRepliesForLeadEvent(params: {
  userId: string;
  email?: string | null;
  recipientId?: string | null;
  event: ScheduledReplyHoldEvent;
  reason?: string;
}): Promise<{ heldCount: number }> {
  if (!db.scheduled_replies?.findMany) {
    return { heldCount: 0 };
  }

  const cleanEmail = params.email?.toLowerCase().trim() || "";
  if (!cleanEmail && !params.recipientId) {
    return { heldCount: 0 };
  }

  const orConditions: any[] = [];
  if (params.recipientId) {
    orConditions.push({ recipient_id: params.recipientId });
  }
  if (cleanEmail) {
    orConditions.push({ to_email: cleanEmail });
  }

  const pending = await db.scheduled_replies.findMany({
    where: {
      user_id: params.userId,
      status: "scheduled",
      OR: orConditions,
    },
  });

  if (!pending || pending.length === 0) {
    return { heldCount: 0 };
  }

  const holdReason = params.reason || HOLD_REASONS[params.event];
  let heldCount = 0;

  for (const row of pending) {
    const res = await db.scheduled_replies.updateMany({
      where: { id: row.id, status: "scheduled" },
      data: {
        status: "held",
        hold_reason: holdReason,
      },
    });
    if ((res?.count ?? 0) > 0) {
      heldCount++;
      try {
        await db.notifications?.create?.({
          data: {
            user_id: params.userId,
            type: `scheduled_reply_held_${params.event}`,
            title: NOTIF_TITLES[params.event],
            body: `Your scheduled reply to ${row.to_email} ("${row.subject}") was held: ${holdReason}`,
            entity_type: "scheduled_reply",
            entity_id: row.id,
          },
        });
      } catch (err) {
        logger.warn({ err, scheduledReplyId: row.id }, "Failed to create held-reply notification");
      }
    }
  }

  if (heldCount > 0) {
    logger.info(
      { userId: params.userId, email: cleanEmail, event: params.event, heldCount },
      "Held pending scheduled replies due to lead event"
    );
  }

  return { heldCount };
}
