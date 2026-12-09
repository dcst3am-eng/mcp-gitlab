import { z } from 'zod';
import { type GitLabClient } from '../gitlab/client.js';
import { toMcpError, type McpToolResult } from '../utils/errors.js';
import { truncateForLlm } from '../utils/response.js';

export const listPipelineJobsSchema = z.object({
  projectId: z.string().min(1).describe('Project ID or path'),
  pipelineId: z.number().int().positive().describe('Pipeline ID'),
});
export async function listPipelineJobs(
  client: GitLabClient,
  input: z.infer<typeof listPipelineJobsSchema>,
): Promise<McpToolResult> {
  const result = await client.fetchAll<unknown>(
    `projects/${encodeURIComponent(input.projectId)}/pipelines/${input.pipelineId}/jobs?include_retried=true`,
  );
  if (!result.ok) return toMcpError(result.error);
  return {
    content: [{ type: 'text', text: truncateForLlm(JSON.stringify(result.value, null, 2)) }],
  };
}
