import { z } from 'zod';
import { type GitLabClient } from '../gitlab/client.js';
import { type GitLabDraftNote, type GitLabMRDiffRefs } from '../gitlab/types.js';
import { createError, toMcpError, type McpToolResult } from '../utils/errors.js';

export const createMrDraftCommentSchema = z.object({
  projectId: z.string().describe('The ID or URL-encoded path of the project'),
  mrIid: z.number().int().positive().describe('The internal ID of the merge request'),
  body: z.string().min(1).describe('The content of the unpublished draft comment'),
  filePath: z.string().min(1).optional().describe('New file path in the MR diff'),
  oldPath: z.string().min(1).optional().describe('Old file path if the file was renamed'),
  line: z.number().int().positive().optional().describe('Line number on the new side of the diff'),
  confirm: z.boolean().describe('Explicit confirmation to save the draft in GitLab'),
});

export type CreateMrDraftCommentInput = z.infer<typeof createMrDraftCommentSchema>;

export async function createMrDraftComment(
  client: GitLabClient,
  input: CreateMrDraftCommentInput,
): Promise<McpToolResult> {
  const { projectId, mrIid, body, filePath, oldPath, line, confirm } = input;

  if (!confirm) {
    return toMcpError(
      createError(
        'CONFIRMATION_REQUIRED',
        'Confirmation required. Set confirm: true to save a draft.',
      ),
    );
  }

  if ((filePath === undefined) !== (line === undefined) || (oldPath && !filePath)) {
    return toMcpError(
      createError('INVALID_DRAFT_POSITION', 'filePath and line must be provided together.'),
    );
  }

  const path = `projects/${encodeURIComponent(projectId)}/merge_requests/${mrIid}`;
  const payload: { note: string; position?: Record<string, string | number> } = { note: body };

  if (filePath !== undefined && line !== undefined) {
    const mr = await client.request<GitLabMRDiffRefs>(path);
    if (!mr.ok) return toMcpError(mr.error);

    const refs = mr.value.diff_refs;
    if (!refs?.base_sha || !refs.start_sha || !refs.head_sha) {
      return toMcpError(
        createError('MR_DIFF_NOT_READY', 'MR diff references are not available yet.'),
      );
    }

    payload.position = {
      base_sha: refs.base_sha,
      start_sha: refs.start_sha,
      head_sha: refs.head_sha,
      old_path: oldPath ?? filePath,
      new_path: filePath,
      position_type: 'text',
      new_line: line,
    };
  }

  const result = await client.request<GitLabDraftNote>(
    `${path}/draft_notes`,
    { method: 'POST', body: JSON.stringify(payload) },
    0,
  );
  if (!result.ok) return toMcpError(result.error);

  return {
    content: [
      { type: 'text', text: `Draft comment ${result.value.id} saved. It is not published.` },
    ],
  };
}
