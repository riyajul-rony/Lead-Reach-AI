import { z } from "zod";
import { db } from "@/server/db";
import { isPrismaInvalidUuidError, shouldRejectInvalidUuid } from "@/lib/route-id";

export const LEAD_LIST_NAME_MAX_LEN = 80;
export const SAVE_TO_LIST_MAX_LEADS = 500;

export class LeadListNotFoundError extends Error {
  status = 404;
  constructor(message = "Lead list not found") {
    super(message);
    this.name = "LeadListNotFoundError";
  }
}

export class LeadListConflictError extends Error {
  status = 409;
  constructor(message = "A list with this name already exists") {
    super(message);
    this.name = "LeadListConflictError";
  }
}

export const listNameSchema = z
  .string()
  .trim()
  .min(1, "List name cannot be empty")
  .max(LEAD_LIST_NAME_MAX_LEN, `List name cannot exceed ${LEAD_LIST_NAME_MAX_LEN} characters`);

export interface LeadListSummary {
  id: string;
  name: string;
  memberCount: number;
  created_at: string;
  updated_at: string;
}

function serializeList(row: any, overrideCount?: number): LeadListSummary {
  return {
    id: row.id,
    name: row.name,
    memberCount: overrideCount ?? Number(row._count?.members ?? 0),
    created_at: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
    updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
  };
}

export async function listUserLeadLists(userId: string): Promise<LeadListSummary[]> {
  const rows = await db.lead_lists.findMany({
    where: { user_id: userId },
    orderBy: { created_at: "desc" },
    include: {
      _count: {
        select: { members: true },
      },
    },
  });
  return (rows || []).map((r: any) => serializeList(r));
}

export async function createLeadList(userId: string, rawName: string): Promise<LeadListSummary> {
  const name = listNameSchema.parse(rawName);

  const duplicate = await db.lead_lists.findFirst({
    where: {
      user_id: userId,
      name: { equals: name, mode: "insensitive" },
    },
  });
  if (duplicate) {
    throw new LeadListConflictError(`List "${name}" already exists`);
  }

  const created = await db.lead_lists.create({
    data: {
      user_id: userId,
      name,
    },
  });
  return serializeList(created, 0);
}

export async function renameLeadList(
  userId: string,
  listId: string,
  rawName: string
): Promise<LeadListSummary> {
  if (shouldRejectInvalidUuid(listId)) {
    throw new LeadListNotFoundError();
  }

  const name = listNameSchema.parse(rawName);

  let existing: any = null;
  try {
    existing = await db.lead_lists.findFirst({
      where: { id: listId, user_id: userId },
    });
  } catch (err) {
    if (isPrismaInvalidUuidError(err)) throw new LeadListNotFoundError();
    throw err;
  }

  if (!existing) {
    throw new LeadListNotFoundError();
  }

  const duplicate = await db.lead_lists.findFirst({
    where: {
      user_id: userId,
      name: { equals: name, mode: "insensitive" },
      id: { not: listId },
    },
  });
  if (duplicate) {
    throw new LeadListConflictError(`List "${name}" already exists`);
  }

  const updated = await db.lead_lists.update({
    where: { id: listId },
    data: { name },
  });

  const memberCount = await db.lead_list_members.count({ where: { list_id: listId } });
  return serializeList(updated, memberCount);
}

/**
 * Deletes a lead list and its `lead_list_members` entries ONLY.
 * Never deletes any `leads` rows.
 */
export async function deleteLeadList(userId: string, listId: string): Promise<{ id: string }> {
  if (shouldRejectInvalidUuid(listId)) {
    throw new LeadListNotFoundError();
  }

  let existing: any = null;
  try {
    existing = await db.lead_lists.findFirst({
      where: { id: listId, user_id: userId },
    });
  } catch (err) {
    if (isPrismaInvalidUuidError(err)) throw new LeadListNotFoundError();
    throw err;
  }

  if (!existing) {
    throw new LeadListNotFoundError();
  }

  await db.lead_lists.delete({
    where: { id: listId },
  });

  return { id: listId };
}

export const saveLeadsToListSchema = z
  .object({
    listId: z.string().trim().min(1).optional(),
    createListName: z.string().trim().optional(),
    leadIds: z
      .array(z.string().trim().min(1))
      .max(
        SAVE_TO_LIST_MAX_LEADS,
        `Cannot save more than ${SAVE_TO_LIST_MAX_LEADS} leads to a list at once`
      )
      .optional(),
    searchId: z.string().trim().min(1).optional(),
  })
  .refine((d) => Boolean(d.listId || d.createListName), {
    message: "Choose an existing list or enter a new list name",
  })
  .refine((d) => Boolean((d.leadIds && d.leadIds.length > 0) || d.searchId), {
    message: "Provide leadIds or searchId to save",
  });

export async function saveLeadsToList(
  userId: string,
  input: z.infer<typeof saveLeadsToListSchema>
) {
  let targetList: LeadListSummary;

  if (input.createListName) {
    targetList = await createLeadList(userId, input.createListName);
  } else {
    const listId = input.listId!;
    if (shouldRejectInvalidUuid(listId)) {
      throw new LeadListNotFoundError();
    }
    let found: any = null;
    try {
      found = await db.lead_lists.findFirst({
        where: { id: listId, user_id: userId },
      });
    } catch (err) {
      if (isPrismaInvalidUuidError(err)) throw new LeadListNotFoundError();
      throw err;
    }
    if (!found) {
      throw new LeadListNotFoundError();
    }
    const existingCount = await db.lead_list_members.count({ where: { list_id: found.id } });
    targetList = serializeList(found, existingCount);
  }

  let candidateLeadIds: string[] = [];

  if (input.leadIds && input.leadIds.length > 0) {
    const uniqueInputIds = Array.from(new Set(input.leadIds)).filter(
      (id) => !shouldRejectInvalidUuid(id)
    );
    if (uniqueInputIds.length > SAVE_TO_LIST_MAX_LEADS) {
      throw new Error(
        `Cannot save more than ${SAVE_TO_LIST_MAX_LEADS} leads to a list at once`
      );
    }
    if (uniqueInputIds.length > 0) {
      const owned = await db.leads.findMany({
        where: { user_id: userId, id: { in: uniqueInputIds } },
        select: { id: true },
      });
      candidateLeadIds = (owned || []).map((l: any) => l.id).filter(Boolean);
    }
  } else if (input.searchId) {
    if (shouldRejectInvalidUuid(input.searchId)) {
      throw new LeadListNotFoundError("Search not found");
    }
    const search = await db.lead_searches.findFirst({
      where: { id: input.searchId, user_id: userId },
      select: { id: true },
    });
    if (!search) {
      throw new LeadListNotFoundError("Search not found");
    }
    const searchLeads = await db.leads.findMany({
      where: { user_id: userId, search_id: input.searchId },
      select: { id: true },
      take: SAVE_TO_LIST_MAX_LEADS + 1,
    });
    if (searchLeads.length > SAVE_TO_LIST_MAX_LEADS) {
      throw new Error(
        `Cannot save more than ${SAVE_TO_LIST_MAX_LEADS} leads to a list at once. Select a smaller subset of leads.`
      );
    }
    candidateLeadIds = (searchLeads || []).map((l: any) => l.id).filter(Boolean);
  }

  if (candidateLeadIds.length === 0) {
    throw new Error("No saved leads found to add to this list");
  }

  const insertResult = await db.lead_list_members.createMany({
    data: candidateLeadIds.map((leadId) => ({
      list_id: targetList.id,
      lead_id: leadId,
    })),
    skipDuplicates: true,
  });

  const addedCount = Number(insertResult?.count ?? 0);
  const alreadyInListCount = Math.max(0, candidateLeadIds.length - addedCount);
  const updatedCount = await db.lead_list_members.count({ where: { list_id: targetList.id } });

  return {
    list: { ...targetList, memberCount: updatedCount },
    addedCount,
    alreadyInListCount,
    totalProcessed: candidateLeadIds.length,
  };
}
