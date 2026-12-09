import { z } from 'zod';
import { type GitLabClient } from '../gitlab/client.js';
import { createError, toMcpError, type McpToolResult } from '../utils/errors.js';
import { truncateForLlm } from '../utils/response.js';

const fullSha = z.string().regex(/^[0-9a-f]{40}$/);
export const listProjectPipelinesSchema = z.object({
  projectId: z.string().min(1).describe('Project ID or path'),
  ref: z.string().min(1).describe('Exact branch ref'),
  sha: fullSha.describe('Full commit SHA'),
});

const pipelineSchema = z.object({
  id: z.number().int().positive(),
  iid: z.number().int().positive().optional(),
  project_id: z.number().int().positive(),
  ref: z.string(),
  sha: fullSha,
  status: z.string().min(1),
  source: z.literal('push'),
  web_url: z.string().optional(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
});

export async function listProjectPipelines(
  client: GitLabClient,
  input: z.infer<typeof listProjectPipelinesSchema>,
): Promise<McpToolResult> {
  if (!listProjectPipelinesSchema.safeParse(input).success)
    return toMcpError(createError('INVALID_INPUT', 'Project, ref and full SHA are required'));

  const query = new URLSearchParams({ ref: input.ref, sha: input.sha, source: 'push' });
  const result = await client.fetchAll<unknown>(
    `projects/${encodeURIComponent(input.projectId)}/pipelines?${query}`,
  );
  if (!result.ok) return toMcpError(result.error);

  const pipelines = z.array(pipelineSchema).safeParse(result.value);
  const numericProject = /^[0-9]+$/.test(input.projectId);
  if (
    !pipelines.success ||
    pipelines.data.some(
      (pipeline) =>
        pipeline.ref !== input.ref ||
        pipeline.sha !== input.sha ||
        (numericProject && String(pipeline.project_id) !== input.projectId),
    ) ||
    new Set(pipelines.data.map((pipeline) => pipeline.id)).size !== pipelines.data.length ||
    new Set(pipelines.data.map((pipeline) => pipeline.project_id)).size > 1
  )
    return toMcpError(
      createError('PIPELINE_RESPONSE_INVALID', 'GitLab returned invalid or unrelated pipelines'),
    );

  const text = JSON.stringify(pipelines.data);
  if (text !== truncateForLlm(text))
    return toMcpError(
      createError('PIPELINE_RESPONSE_TOO_LARGE', 'GitLab pipeline response is too large'),
    );

  return { content: [{ type: 'text', text }] };
}
