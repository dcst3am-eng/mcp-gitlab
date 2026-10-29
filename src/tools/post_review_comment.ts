import { z } from 'zod';
import { type GitLabClient } from '../gitlab/client.js';
import { toMcpError, createError, type McpToolResult } from '../utils/errors.js';

export const postReviewCommentSchema = z.object({
  projectId: z.string().describe('The ID or URL-encoded path of the project'),
  mrIid: z.number().describe('The internal ID of the merge request'),
  body: z.string().describe('The content of the comment'),
  line: z
    .number()
    .optional()
    .describe('The line number in the file (informational if SHA not provided)'),
  filePath: z
    .string()
    .optional()
    .describe('The path of the file (informational if SHA not provided)'),
  confirm: z.boolean().describe('Explicit confirmation to post the comment'),
});

export type PostReviewCommentInput = z.infer<typeof postReviewCommentSchema>;

export async function postReviewComment(
  client: GitLabClient,
  input: PostReviewCommentInput,
): Promise<McpToolResult> {
  const { projectId, mrIid, body, line, filePath, confirm } = input;

  if (!confirm) {
    return toMcpError(
      createError(
        'CONFIRMATION_REQUIRED',
        'Confirmation required. This is a mutating operation. Please set confirm: true to proceed.',
      ),
    );
  }

  let finalBody = body;
  if (filePath && line) {
    finalBody = `On ${filePath}:${line}\n\n${body}`;
  } else if (filePath) {
    finalBody = `On ${filePath}\n\n${body}`;
  }

  const result = await client.request(
    `projects/${encodeURIComponent(projectId)}/merge_requests/${mrIid}/notes`,
    {
      method: 'POST',
      body: JSON.stringify({ body: finalBody }),
    },
  );

  if (!result.ok) {
    return toMcpError(result.error);
  }

  return {
    content: [
      {
        type: 'text',
        text: `Comment posted successfully.`,
      },
    ],
  };
}
