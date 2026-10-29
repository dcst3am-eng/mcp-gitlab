import { z } from 'zod';
import { type GitLabClient } from '../gitlab/client.js';
import { toMcpError, type McpToolResult } from '../utils/errors.js';
import { type GitLabMR } from '../gitlab/types.js';

export const getMrsByIssueSchema = z.object({
  projectId: z.string().describe('The ID or URL-encoded path of the project'),
  issueIid: z
    .number()
    .int()
    .positive()
    .describe('The internal ID (IID) of the GitLab issue whose related merge requests to fetch'),
});

export type GetMrsByIssueInput = z.infer<typeof getMrsByIssueSchema>;

export async function getMrsByIssue(
  client: GitLabClient,
  input: GetMrsByIssueInput,
): Promise<McpToolResult> {
  const { projectId, issueIid } = input;
  const path = `projects/${encodeURIComponent(projectId)}/issues/${issueIid}/related_merge_requests`;

  const result = await client.fetchAll<GitLabMR>(path);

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
