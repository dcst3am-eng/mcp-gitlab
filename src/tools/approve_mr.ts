import { z } from 'zod';
import { type GitLabClient } from '../gitlab/client.js';
import { toMcpError, createError, type McpToolResult } from '../utils/errors.js';

export const approveMrSchema = z.object({
  projectId: z.string().describe('The ID or URL-encoded path of the project'),
  mrIid: z.number().describe('The internal ID of the merge request'),
  confirm: z.boolean().describe('Explicit confirmation to approve the merge request'),
});

export type ApproveMrInput = z.infer<typeof approveMrSchema>;

export async function approveMr(
  client: GitLabClient,
  input: ApproveMrInput,
): Promise<McpToolResult> {
  const { projectId, mrIid, confirm } = input;

  if (!confirm) {
    return toMcpError(
      createError(
        'CONFIRMATION_REQUIRED',
        'Confirmation required. This is a mutating operation. Please set confirm: true to proceed.',
      ),
    );
  }

  const result = await client.request(
    `projects/${encodeURIComponent(projectId)}/merge_requests/${mrIid}/approve`,
    {
      method: 'POST',
    },
  );

  if (!result.ok) {
    return toMcpError(result.error);
  }

  return {
    content: [
      {
        type: 'text',
        text: `Merge request approved successfully.`,
      },
    ],
  };
}
