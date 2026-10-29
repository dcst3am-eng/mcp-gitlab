import { z } from 'zod';
import { type GitLabClient } from '../gitlab/client.js';
import { toMcpError, type McpToolResult } from '../utils/errors.js';
import { type GitLabMR } from '../gitlab/types.js';
import { truncateForLlm } from '../utils/response.js';

export const listOpenMrsSchema = z.object({
  projectId: z.string().describe('The ID or URL-encoded path of the project'),
  state: z
    .enum(['opened', 'merged', 'closed', 'all'])
    .optional()
    .default('opened')
    .describe('Return "opened", "merged", "closed" or "all" merge requests'),
});

export type ListOpenMrsInput = z.infer<typeof listOpenMrsSchema>;

export async function listOpenMrs(
  client: GitLabClient,
  input: ListOpenMrsInput,
): Promise<McpToolResult> {
  const { projectId, state } = input;
  // fetchAll<GitLabMR> (not GitLabMR[]) — fetchAll already returns Result<T[]>
  const result = await client.fetchAll<GitLabMR>(
    `projects/${encodeURIComponent(projectId)}/merge_requests?state=${state}`,
  );

  if (!result.ok) {
    return toMcpError(result.error);
  }

  return {
    content: [
      {
        type: 'text',
        text: truncateForLlm(JSON.stringify(result.value, null, 2)),
      },
    ],
  };
}
