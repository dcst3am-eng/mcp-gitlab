import { z } from 'zod';
import { type GitLabClient } from '../gitlab/client.js';
import { toMcpError, type McpToolResult } from '../utils/errors.js';
import { type GitLabMR } from '../gitlab/types.js';

export const getMrDetailsSchema = z.object({
  projectId: z.string().describe('The ID or URL-encoded path of the project'),
  mrIid: z.number().describe('The internal ID of the merge request'),
});

export type GetMrDetailsInput = z.infer<typeof getMrDetailsSchema>;

export async function getMrDetails(
  client: GitLabClient,
  input: GetMrDetailsInput,
): Promise<McpToolResult> {
  const { projectId, mrIid } = input;
  const result = await client.request<GitLabMR>(
    `projects/${encodeURIComponent(projectId)}/merge_requests/${mrIid}`,
  );

  if (!result.ok) {
    return toMcpError(result.error);
  }

  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(result.value, null, 2),
      },
    ],
  };
}
