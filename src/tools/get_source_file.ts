import { z } from 'zod';
import { type GitLabClient } from '../gitlab/client.js';
import { toMcpError, type McpToolResult } from '../utils/errors.js';
import { type GitLabFile } from '../gitlab/types.js';

export const getSourceFileSchema = z.object({
  projectId: z.string().describe('The ID or URL-encoded path of the project'),
  filePath: z.string().describe('The full path of the file. URL-encoded by the tool.'),
  ref: z.string().describe('The name of branch, tag or commit'),
});

export type GetSourceFileInput = z.infer<typeof getSourceFileSchema>;

export async function getSourceFile(
  client: GitLabClient,
  input: GetSourceFileInput,
): Promise<McpToolResult> {
  const { projectId, filePath, ref } = input;
  const result = await client.request<GitLabFile>(
    `projects/${encodeURIComponent(projectId)}/repository/files/${encodeURIComponent(filePath)}?ref=${encodeURIComponent(ref)}`,
  );

  if (!result.ok) {
    if (result.error.code === 'GITLAB_API_ERROR' && result.error.context?.status === 404) {
      return {
        content: [{ type: 'text', text: `Error: File not found: ${filePath} at ref ${ref}` }],
        isError: true,
      };
    }
    return toMcpError(result.error);
  }

  if (result.value.size > 1024 * 1024 * 5) {
    // 5MB limit for safety in MCP context
    return {
      content: [
        {
          type: 'text',
          text: `Error: File is too large (${(result.value.size / 1024 / 1024).toFixed(2)} MB). Code review of such large files is not recommended via MCP.`,
        },
      ],
      isError: true,
    };
  }

  try {
    const content = Buffer.from(result.value.content, 'base64').toString('utf-8');
    return {
      content: [
        {
          type: 'text',
          text: content,
        },
      ],
    };
  } catch (_error) {
    return {
      content: [{ type: 'text', text: `Error: Failed to decode file content (Base64).` }],
      isError: true,
    };
  }
}
