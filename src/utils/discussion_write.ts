import { createHash } from 'node:crypto';
import { z } from 'zod';
import { type GitLabClient } from '../gitlab/client.js';
import { getGitLabWriteContext } from '../tools/controlled_discussions.js';
import { createError, toMcpError, type McpToolResult } from './errors.js';

const sha = z
  .string()
  .regex(/^[0-9a-f]{40}$/)
  .describe('Full Git SHA');
export const discussionWriteSchema = z.object({
  projectId: z
    .string()
    .regex(/^[1-9]\d*$/)
    .describe('Numeric GitLab project ID'),
  mrIid: z.number().int().positive().describe('Merge request IID'),
  discussionId: z.string().min(1).describe('Existing discussion ID'),
  expectedRevision: z
    .object({
      base_sha: sha,
      start_sha: sha,
      head_sha: sha,
      target_branch_head_sha: sha,
      diff_version_id: z.number().int().positive().describe('Reviewed diff version ID'),
    })
    .describe('Complete revision observed by the trusted workflow'),
  expectedDiscussionSha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional()
    .describe('Assessed discussion note digest'),
  confirm: z.boolean().describe('Explicit permission to perform this operation'),
});
export type DiscussionWriteInput = z.infer<typeof discussionWriteSchema>;
export const discussionSchema = z.object({
  id: z.string(),
  notes: z
    .array(
      z.object({
        id: z.number().int().positive(),
        body: z.string(),
        author: z.object({ id: z.number().int().positive() }),
        updated_at: z.string().optional(),
        system: z.boolean().optional(),
        resolvable: z.boolean(),
        resolved: z.boolean().nullish(),
      }),
    )
    .min(1),
});

export function writeError(code: string, message: string): McpToolResult {
  return toMcpError(createError(code, message));
}
export function writeResult(value: unknown): McpToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] };
}
export function discussionPath(input: DiscussionWriteInput): string {
  return `projects/${encodeURIComponent(input.projectId)}/merge_requests/${input.mrIid}/discussions/${encodeURIComponent(input.discussionId)}`;
}
export function discussionWriteAllowed(input: DiscussionWriteInput): McpToolResult | undefined {
  if (
    process.env.MCP_CAPABILITY_PROFILE !== 'discussion_writer' ||
    process.env.GITLAB_DISCUSSION_WRITE_ENABLED !== 'true'
  )
    return writeError('WRITE_CAPABILITY_REQUIRED', 'Discussion writer capability is unavailable');
  if (input.confirm !== true)
    return writeError('CONFIRMATION_REQUIRED', 'Explicit confirmation is required');
  if (!discussionWriteSchema.safeParse(input).success)
    return writeError(
      'INVALID_INPUT',
      'Complete expected revision and discussion identity are required',
    );
  return undefined;
}
type DiscussionRead =
  | { value: z.infer<typeof discussionSchema>; error?: never }
  | { error: McpToolResult; value?: never };

export async function readDiscussion(
  client: GitLabClient,
  input: DiscussionWriteInput,
): Promise<DiscussionRead> {
  const response = await client.request<unknown>(discussionPath(input));
  if (!response.ok) return { error: toMcpError(response.error) };
  const parsed = discussionSchema.safeParse(response.value);
  if (
    !parsed.success ||
    parsed.data.id !== input.discussionId ||
    JSON.stringify(response.value).length > 200_000 ||
    new Set(parsed.data.notes.map((note) => note.id)).size !== parsed.data.notes.length
  )
    return {
      error: writeError(
        'DISCUSSION_UNAVAILABLE',
        'Complete existing discussion could not be verified',
      ),
    };
  return { value: parsed.data };
}
export async function checkDiscussionRevision(
  client: GitLabClient,
  input: DiscussionWriteInput,
): Promise<{ actorId: number; error?: never } | { error: McpToolResult; actorId?: never }> {
  const response = await getGitLabWriteContext(client, input);
  if (response.isError) return { error: response };
  const value = JSON.parse(response.content[0]?.text ?? '{}') as {
    project_id: number;
    revision: Record<string, unknown>;
    user: { id: number; state: string; locked: boolean };
    membership: { user_id: number; state: string; access_level: number };
  };
  if (
    value.user.state !== 'active' ||
    value.user.locked !== false ||
    value.membership.user_id !== value.user.id ||
    value.membership.state !== 'active' ||
    value.membership.access_level < 30 ||
    String(value.project_id) !== input.projectId ||
    Object.entries(input.expectedRevision).some(
      ([key, expected]) => value.revision[key] !== expected,
    )
  )
    return {
      error: writeError('STALE_REVIEW', 'MR revision changed before discussion write'),
    };
  return { actorId: value.user.id };
}

// Serialize writes within this MCP process; reconciliation still uses GitLab as the authority.
const pending = new Map<string, Promise<unknown>>();
export async function withDiscussionWrite(
  input: DiscussionWriteInput,
  run: () => Promise<McpToolResult>,
): Promise<McpToolResult> {
  const key = discussionPath(input);
  const previous = pending.get(key) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(run);
  pending.set(key, current);
  try {
    return await current;
  } finally {
    if (pending.get(key) === current) pending.delete(key);
  }
}

export function discussionDigest(discussion: z.infer<typeof discussionSchema>): string {
  return createHash('sha256')
    .update(
      JSON.stringify(
        discussion.notes.map((note) => [
          note.id,
          note.author.id,
          note.body,
          note.updated_at ?? null,
          note.system === true,
        ]),
      ),
    )
    .digest('hex');
}
export async function checkDiscussionFreshness(
  client: GitLabClient,
  input: DiscussionWriteInput,
  before: z.infer<typeof discussionSchema>,
): Promise<McpToolResult | undefined> {
  if (
    input.expectedDiscussionSha256 !== undefined &&
    discussionDigest(before) !== input.expectedDiscussionSha256
  )
    return writeError('STALE_DISCUSSION', 'Discussion differs from the assessed notes');
  const fresh = await readDiscussion(client, input);
  if (fresh.error) return fresh.error;
  if (JSON.stringify(fresh.value) !== JSON.stringify(before))
    return writeError('STALE_DISCUSSION', 'Discussion changed before write');
  return undefined;
}
