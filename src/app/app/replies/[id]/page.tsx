import { notFound } from "next/navigation";
import { requireUser } from "@/server/auth/guards";
import { getInboxThreadDetail } from "@/server/email/inbox-reply-service";
import { ReplyConversationClient } from "@/components/outreach/reply-conversation-client";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Conversation — Replies Inbox — Lead Reach AI",
  description: "Full email conversation thread with reply composer and scheduling.",
};

export default async function ReplyConversationPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;

  const detail = await getInboxThreadDetail(user.id, id, {
    attemptImapBackfill: false,
  });

  if (!detail) {
    notFound();
  }

  return <ReplyConversationClient initialDetail={detail} />;
}
