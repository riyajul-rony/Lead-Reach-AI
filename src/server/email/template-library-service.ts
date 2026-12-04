import { z } from "zod";
import { db } from "@/server/db";
import { getOrCreateDefaultWorkspace } from "@/server/workspace/settings";
import { isPrismaInvalidUuidError, shouldRejectInvalidUuid } from "@/lib/route-id";

export class TemplateWorkspaceForbiddenError extends Error {
  status = 404;
  constructor(message = "Template not found.") {
    super(message);
    this.name = "TemplateWorkspaceForbiddenError";
  }
}

export class TemplateNotFoundError extends Error {
  status = 404;
  constructor(message = "Template not found.") {
    super(message);
    this.name = "TemplateNotFoundError";
  }
}

export const templateVariantSchema = z.object({
  label: z.string().trim().min(1).max(32),
  subject_template: z.string().trim().min(1, "Variant subject is required").max(500),
  body_template: z.string().trim().min(1, "Variant body is required").max(20000),
  weight: z.number().int().min(1).max(100).optional().default(50),
});

export const createTemplateInputSchema = z.object({
  workspaceId: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1, "Template name is required").max(120),
  category: z.string().trim().max(60).optional().nullable(),
  subject_template: z.string().trim().min(1, "Subject template is required").max(500),
  body_template: z.string().trim().min(1, "Body template is required").max(20000),
  variants: z.array(templateVariantSchema).max(5).optional().default([]),
});

export const updateTemplateInputSchema = z
  .object({
    workspaceId: z.string().trim().min(1).optional(),
    name: z.string().trim().min(1, "Template name is required").max(120).optional(),
    category: z.string().trim().max(60).optional().nullable(),
    subject_template: z.string().trim().min(1, "Subject template is required").max(500).optional(),
    body_template: z.string().trim().min(1, "Body template is required").max(20000).optional(),
    variants: z.array(templateVariantSchema).max(5).optional(),
  })
  .refine(
    (val) =>
      val.name !== undefined ||
      val.category !== undefined ||
      val.subject_template !== undefined ||
      val.body_template !== undefined ||
      val.variants !== undefined,
    { message: "At least one template field must be provided for update." }
  );

export type TemplateVariant = z.infer<typeof templateVariantSchema>;

export interface OutreachTemplateDTO {
  id: string;
  user_id: string;
  workspace_id: string;
  name: string;
  category: string | null;
  subject_template: string;
  body_template: string;
  variants: TemplateVariant[];
  created_at: string;
  updated_at: string;
}

const TEMPLATE_SELECT = {
  id: true,
  user_id: true,
  workspace_id: true,
  name: true,
  category: true,
  subject_template: true,
  body_template: true,
  variants: true,
  created_at: true,
  updated_at: true,
} as const;

function normalizeVariants(raw: unknown): TemplateVariant[] {
  if (!Array.isArray(raw)) return [];
  const parsed: TemplateVariant[] = [];
  for (const item of raw) {
    const res = templateVariantSchema.safeParse(item);
    if (res.success) parsed.push(res.data);
  }
  return parsed;
}

function serializeTemplate(row: any): OutreachTemplateDTO {
  return {
    id: row.id,
    user_id: row.user_id,
    workspace_id: row.workspace_id,
    name: row.name,
    category: row.category ?? null,
    subject_template: row.subject_template,
    body_template: row.body_template,
    variants: normalizeVariants(row.variants),
    created_at: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
    updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
  };
}

/**
 * Resolves the workspace ID and enforces server-side workspace ownership for `userId`.
 */
export async function resolveOwnedWorkspaceId(
  userId: string,
  requestedWorkspaceId?: string | null
): Promise<string> {
  if (requestedWorkspaceId && requestedWorkspaceId.trim()) {
    const trimmedWsId = requestedWorkspaceId.trim();
    if (shouldRejectInvalidUuid(trimmedWsId)) {
      throw new TemplateNotFoundError("Workspace not found.");
    }
    let owned: { id: string } | null = null;
    try {
      owned = await db.workspaces.findFirst({
        where: { id: trimmedWsId, user_id: userId },
        select: { id: true },
      });
    } catch (err) {
      if (isPrismaInvalidUuidError(err)) {
        throw new TemplateNotFoundError("Workspace not found.");
      }
      throw err;
    }
    if (!owned) {
      throw new TemplateNotFoundError("Workspace not found.");
    }
    return owned.id;
  }

  const ws = await getOrCreateDefaultWorkspace(userId);
  return ws.id;
}

async function assertTemplateWorkspaceOwnership(
  userId: string,
  templateId: string,
  requestedWorkspaceId?: string | null
) {
  if (shouldRejectInvalidUuid(templateId)) {
    throw new TemplateNotFoundError();
  }

  if (requestedWorkspaceId && requestedWorkspaceId.trim()) {
    await resolveOwnedWorkspaceId(userId, requestedWorkspaceId);
  }

  let existing: any = null;
  try {
    existing = await db.outreach_templates.findUnique({
      where: { id: templateId },
      select: TEMPLATE_SELECT,
    });
  } catch (err) {
    if (isPrismaInvalidUuidError(err)) {
      throw new TemplateNotFoundError();
    }
    throw err;
  }

  if (!existing || existing.user_id !== userId) {
    throw new TemplateNotFoundError();
  }

  let ownedWs: { id: string } | null = null;
  try {
    ownedWs = await db.workspaces.findFirst({
      where: { id: existing.workspace_id, user_id: userId },
      select: { id: true },
    });
  } catch (err) {
    if (isPrismaInvalidUuidError(err)) {
      throw new TemplateNotFoundError();
    }
    throw err;
  }

  if (!ownedWs) {
    throw new TemplateNotFoundError();
  }

  if (requestedWorkspaceId && requestedWorkspaceId.trim() && existing.workspace_id !== requestedWorkspaceId.trim()) {
    throw new TemplateNotFoundError();
  }

  return existing;
}

export async function listOutreachTemplates(
  userId: string,
  options?: {
    workspaceId?: string | null;
    search?: string | null;
    page?: number;
    pageSize?: number;
  }
): Promise<{
  templates: OutreachTemplateDTO[];
  total: number;
  page: number;
  pageSize: number;
  workspaceId: string;
}> {
  const workspaceId = await resolveOwnedWorkspaceId(userId, options?.workspaceId);
  const page = Math.max(1, options?.page ?? 1);
  const pageSize = Math.max(1, Math.min(options?.pageSize ?? 20, 50));
  const skip = (page - 1) * pageSize;
  const search = typeof options?.search === "string" ? options.search.trim() : "";

  const where: any = {
    user_id: userId,
    workspace_id: workspaceId,
  };
  if (search) {
    where.OR = [
      { name: { contains: search, mode: "insensitive" } },
      { subject_template: { contains: search, mode: "insensitive" } },
      { category: { contains: search, mode: "insensitive" } },
    ];
  }

  const [rows, total] = await Promise.all([
    db.outreach_templates.findMany({
      where,
      select: TEMPLATE_SELECT,
      orderBy: { updated_at: "desc" },
      skip,
      take: pageSize,
    }),
    db.outreach_templates.count({ where }),
  ]);

  return {
    templates: rows.map(serializeTemplate),
    total,
    page,
    pageSize,
    workspaceId,
  };
}

export async function getOutreachTemplateById(
  userId: string,
  templateId: string,
  workspaceId?: string | null
): Promise<OutreachTemplateDTO> {
  const existing = await assertTemplateWorkspaceOwnership(userId, templateId, workspaceId);
  return serializeTemplate(existing);
}

export async function createOutreachTemplate(
  userId: string,
  input: z.infer<typeof createTemplateInputSchema>
): Promise<OutreachTemplateDTO> {
  const workspaceId = await resolveOwnedWorkspaceId(userId, input.workspaceId);
  const created = await db.outreach_templates.create({
    data: {
      user_id: userId,
      workspace_id: workspaceId,
      name: input.name.trim(),
      category: input.category ? input.category.trim() : null,
      subject_template: input.subject_template.trim(),
      body_template: input.body_template,
      variants: input.variants ?? [],
    },
    select: TEMPLATE_SELECT,
  });

  return serializeTemplate(created);
}

export async function updateOutreachTemplate(
  userId: string,
  templateId: string,
  input: z.infer<typeof updateTemplateInputSchema>
): Promise<OutreachTemplateDTO> {
  const existing = await assertTemplateWorkspaceOwnership(userId, templateId, input.workspaceId);

  const updated = await db.outreach_templates.update({
    where: { id: existing.id },
    data: {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.category !== undefined
        ? { category: input.category ? input.category.trim() : null }
        : {}),
      ...(input.subject_template !== undefined
        ? { subject_template: input.subject_template.trim() }
        : {}),
      ...(input.body_template !== undefined ? { body_template: input.body_template } : {}),
      ...(input.variants !== undefined ? { variants: input.variants } : {}),
      updated_at: new Date(),
    },
    select: TEMPLATE_SELECT,
  });

  return serializeTemplate(updated);
}

export async function duplicateOutreachTemplate(
  userId: string,
  templateId: string,
  workspaceId?: string | null
): Promise<OutreachTemplateDTO> {
  const existing = await assertTemplateWorkspaceOwnership(userId, templateId, workspaceId);

  const copyName = `${existing.name} (Copy)`.slice(0, 120);
  const created = await db.outreach_templates.create({
    data: {
      user_id: userId,
      workspace_id: existing.workspace_id,
      name: copyName,
      category: existing.category ?? null,
      subject_template: existing.subject_template,
      body_template: existing.body_template,
      variants: normalizeVariants(existing.variants),
    },
    select: TEMPLATE_SELECT,
  });

  return serializeTemplate(created);
}

export async function deleteOutreachTemplate(
  userId: string,
  templateId: string,
  workspaceId?: string | null
): Promise<{ deleted: true; id: string }> {
  const existing = await assertTemplateWorkspaceOwnership(userId, templateId, workspaceId);
  await db.outreach_templates.delete({ where: { id: existing.id } });
  return { deleted: true, id: existing.id };
}
