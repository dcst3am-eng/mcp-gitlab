import { z } from 'zod';
import { type GitLabClient } from '../gitlab/client.js';
import { createError, toMcpError, type McpToolResult } from '../utils/errors.js';

const identity = {
  projectId: z
    .string()
    .regex(/^[1-9]\d*$/)
    .refine((value) => Number.isSafeInteger(Number(value))),
  mrIid: z.number().int().positive(),
};

export const getMrNotesPageSchema = z.object({
  ...identity,
  page: z.number().int().positive().default(1),
  perPage: z.number().int().min(1).max(100).default(20),
});

export const getMrNoteSchema = z.object({
  ...identity,
  noteId: z.number().int().positive(),
});

export const createMrInternalNoteSchema = z.object({
  ...identity,
  body: z.string().min(1).max(1_000_000),
  internal: z.literal(true),
  confirm: z.literal(true),
});

const MAX_RESPONSE_CHARS = 2_000_000;

function result(value: unknown): McpToolResult {
  const text = JSON.stringify(value);
  if (text.length > MAX_RESPONSE_CHARS) {
    return toMcpError(
      createError(
        'RESPONSE_TOO_LARGE',
        'Untruncated note page exceeds response limit; retry with perPage=1',
      ),
    );
  }
  return { content: [{ type: 'text', text }] };
}

export async function getMrNotesPage(
  client: GitLabClient,
  input: z.infer<typeof getMrNotesPageSchema>,
): Promise<McpToolResult> {
  const { projectId, mrIid, page, perPage } = input;
  const path = `projects/${encodeURIComponent(projectId)}/merge_requests/${mrIid}/notes`;
  const response = await client.fetchPage<unknown>(path, page, perPage);
  if (!response.ok) return toMcpError(response.error);
  return result({
    project_id: Number(projectId),
    mr_iid: mrIid,
    page,
    notes: response.value.items,
    next_page: response.value.nextPage,
    complete: response.value.complete,
  });
}

export async function getMrNote(
  client: GitLabClient,
  input: z.infer<typeof getMrNoteSchema>,
): Promise<McpToolResult> {
  const { projectId, mrIid, noteId } = input;
  const response = await client.request<unknown>(
    `projects/${encodeURIComponent(projectId)}/merge_requests/${mrIid}/notes/${noteId}`,
  );
  if (!response.ok) return toMcpError(response.error);
  return result(response.value);
}

export async function createMrInternalNote(
  client: GitLabClient,
  input: z.infer<typeof createMrInternalNoteSchema>,
): Promise<McpToolResult> {
  const { projectId, mrIid, body, internal, confirm } = input;
  if (internal !== true || confirm !== true) {
    return toMcpError(
      createError('CONFIRMATION_REQUIRED', 'Explicit internal=true and confirm=true are required'),
    );
  }
  const response = await client.request<Record<string, unknown>>(
    `projects/${encodeURIComponent(projectId)}/merge_requests/${mrIid}/notes`,
    { method: 'POST', body: JSON.stringify({ body, internal: true }) },
    0,
  );
  if (!response.ok) return toMcpError(response.error);
  if (
    !Number.isSafeInteger(response.value.id) ||
    response.value.internal !== true ||
    response.value.body !== body
  ) {
    return toMcpError(
      createError(
        'UNVERIFIED_WRITE',
        'GitLab returned an unverified internal note; reconcile by note ID before retrying',
      ),
    );
  }
  return result(response.value);
}
