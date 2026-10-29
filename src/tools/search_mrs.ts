import { z } from 'zod';
import { type GitLabClient } from '../gitlab/client.js';
import { toMcpError, type McpToolResult } from '../utils/errors.js';
import { type GitLabMR } from '../gitlab/types.js';
import { truncateForLlm } from '../utils/response.js';

export const searchMrsSchema = z.object({
  projectId: z.string().describe('The ID or URL-encoded path of the project'),
  search: z
    .string()
    .optional()
    .describe(
      'Text search across MR title and description. Use to find MRs by task number (e.g. PROJ-123) or keyword',
    ),
  state: z
    .enum(['opened', 'merged', 'closed', 'all'])
    .optional()
    .default('all')
    .describe('Filter by MR state: "opened", "merged", "closed" or "all". Defaults to "all"'),
  authorUsername: z.string().optional().describe("Filter MRs by the author's GitLab username"),
  assigneeUsername: z.string().optional().describe("Filter MRs by the assignee's GitLab username"),
  labels: z
    .string()
    .optional()
    .describe('Filter by comma-separated label names (e.g. "bug,backend")'),
  sourceBranch: z.string().optional().describe('Filter by exact source branch name'),
});

export type SearchMrsInput = z.infer<typeof searchMrsSchema>;

/**
 * Builds a query string from the provided search parameters,
 * omitting any undefined/empty values to avoid polluting the GitLab API request.
 */
function buildQueryParams(input: SearchMrsInput): string {
  const params = new URLSearchParams();

  params.set('state', input.state ?? 'all');

  if (input.search) params.set('search', input.search);
  if (input.authorUsername) params.set('author_username', input.authorUsername);
  if (input.assigneeUsername) params.set('assignee_username', input.assigneeUsername);
  if (input.labels) params.set('labels', input.labels);
  if (input.sourceBranch) params.set('source_branch', input.sourceBranch);

  return params.toString();
}

export async function searchMrs(
  client: GitLabClient,
  input: SearchMrsInput,
): Promise<McpToolResult> {
  const { projectId } = input;
  const query = buildQueryParams(input);
  const path = `projects/${encodeURIComponent(projectId)}/merge_requests?${query}`;

  const result = await client.fetchAll<GitLabMR>(path);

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
