import { z } from 'zod';
import { type GitLabClient } from '../gitlab/client.js';
import { toMcpError, type McpToolResult } from '../utils/errors.js';
import { type GitLabNote } from '../gitlab/types.js';
import { truncateForLlm } from '../utils/response.js';

export const getMrNotesSchema = z.object({
  projectId: z.string().describe('The ID or URL-encoded path of the project'),
  mrIid: z.number().describe('The internal ID of the merge request'),
  includeSystem: z
    .boolean()
    .optional()
    .default(false)
    .describe('Include system notes (e.g. status changes, label updates)'),
});

export type GetMrNotesInput = z.infer<typeof getMrNotesSchema>;

export async function getMrNotes(
  client: GitLabClient,
  input: GetMrNotesInput,
): Promise<McpToolResult> {
  const { projectId, mrIid, includeSystem } = input;
  const result = await client.fetchAll<GitLabNote>(
    `projects/${encodeURIComponent(projectId)}/merge_requests/${mrIid}/notes`,
  );

  if (!result.ok) {
    return toMcpError(result.error);
  }

  let notes = result.value;
  if (!includeSystem) {
    notes = notes.filter((n) => !n.system);
  }

  return {
    content: [
      {
        type: 'text',
        text: truncateForLlm(JSON.stringify(notes, null, 2)),
      },
    ],
  };
}
