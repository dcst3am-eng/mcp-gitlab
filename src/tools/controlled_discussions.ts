import { z } from 'zod';
import { type GitLabClient } from '../gitlab/client.js';
import {
  type GitLabMR,
  type GitLabMRDiffVersion,
  type GitLabMRDiffVersionDetail,
  type GitLabBranch,
} from '../gitlab/types.js';
import { createError, toMcpError, type McpToolResult } from '../utils/errors.js';

const sha = z.string().regex(/^[0-9a-f]{40}$/);
const mr = z.object({ projectId: z.string().min(1), mrIid: z.number().int().positive() });
const revision = z.object({
  base_sha: sha,
  start_sha: sha,
  head_sha: sha,
  target_branch_head_sha: sha,
  diff_version_id: z.number().int().positive(),
});
const position = z
  .object({
    position_type: z.literal('text'),
    base_sha: sha,
    start_sha: sha,
    head_sha: sha,
    old_path: z.string().min(1),
    new_path: z.string().min(1),
    old_line: z.number().int().positive().optional(),
    new_line: z.number().int().positive().optional(),
  })
  .refine((value) => value.old_line !== undefined || value.new_line !== undefined);

export const getGitLabWriteContextSchema = mr;
export const getMrDiffVersionFileSchema = mr.extend({
  diffVersionId: z.number().int().positive(),
  oldPath: z.string().min(1),
  newPath: z.string().min(1),
});
export const getMrDiscussionSchema = mr.extend({ discussionId: z.string().min(1) });
export const createMrInlineDiscussionSchema = mr.extend({
  body: z.string().min(1).max(5000),
  position,
  expectedRevision: revision,
  confirm: z.boolean(),
});

type MrInput = z.infer<typeof mr>;

async function currentRevision(client: GitLabClient, input: MrInput) {
  const path = `projects/${encodeURIComponent(input.projectId)}/merge_requests/${input.mrIid}`;
  const mrResult = await client.request<GitLabMR>(path);
  if (!mrResult.ok) return { error: toMcpError(mrResult.error) };
  const versions = await client.fetchAll<GitLabMRDiffVersion>(`${path}/versions`);
  if (!versions.ok) return { error: toMcpError(versions.error) };
  const branch = await client.request<GitLabBranch>(
    `projects/${encodeURIComponent(input.projectId)}/repository/branches/${encodeURIComponent(mrResult.value.target_branch)}`,
  );
  if (!branch.ok) return { error: toMcpError(branch.error) };
  const latest = versions.value[0];
  if (
    mrResult.value.iid !== input.mrIid ||
    !Number.isInteger(mrResult.value.project_id) ||
    typeof mrResult.value.target_branch !== 'string' ||
    !mrResult.value.target_branch ||
    !latest ||
    !Number.isInteger(latest.id) ||
    latest.state !== 'collected' ||
    !sha.safeParse(mrResult.value.sha).success ||
    !sha.safeParse(branch.value.commit?.id).success ||
    !sha.safeParse(latest.base_commit_sha).success ||
    !sha.safeParse(latest.start_commit_sha).success ||
    !sha.safeParse(latest.head_commit_sha).success ||
    latest.head_commit_sha !== mrResult.value.sha
  ) {
    return {
      error: toMcpError(
        createError('MR_REVISION_UNAVAILABLE', 'Current MR revision is incomplete'),
      ),
    };
  }
  return {
    targetBranch: mrResult.value.target_branch,
    value: {
      project_id: mrResult.value.project_id,
      mr_iid: mrResult.value.iid,
      head_sha: mrResult.value.sha,
      target_branch_head_sha: branch.value.commit.id,
      base_sha: latest.base_commit_sha,
      start_sha: latest.start_commit_sha,
      diff_version_id: latest.id,
    },
  };
}

export async function getGitLabWriteContext(
  client: GitLabClient,
  input: z.infer<typeof getGitLabWriteContextSchema>,
): Promise<McpToolResult> {
  const user = await client.request<{ id: number; state: string; locked: boolean }>('user');
  if (!user.ok) return toMcpError(user.error);
  if (
    !Number.isInteger(user.value.id) ||
    user.value.state !== 'active' ||
    user.value.locked !== false
  )
    return toMcpError(
      createError('GITLAB_IDENTITY_UNAVAILABLE', 'Current token identity is incomplete'),
    );
  const member = await client.request<{ id: number; state: string; access_level: number }>(
    `projects/${encodeURIComponent(input.projectId)}/members/all/${user.value.id}`,
  );
  if (!member.ok) return toMcpError(member.error);
  const current = await currentRevision(client, input);
  if (current.error) return current.error;
  if (
    !current.value ||
    member.value.id !== user.value.id ||
    member.value.state !== 'active' ||
    !Number.isInteger(member.value.access_level)
  )
    return toMcpError(
      createError('GITLAB_MEMBERSHIP_UNAVAILABLE', 'Effective membership is incomplete'),
    );
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          source: 'gitlab-api',
          checked_at: new Date().toISOString(),
          project_id: current.value.project_id,
          mr_iid: current.value.mr_iid,
          target_branch: current.targetBranch,
          user: { id: user.value.id, state: user.value.state, locked: user.value.locked },
          membership: {
            project_id: current.value.project_id,
            user_id: member.value.id,
            state: member.value.state,
            access_level: member.value.access_level,
          },
          revision: current.value,
        }),
      },
    ],
  };
}

export async function getMrDiffVersionFile(
  client: GitLabClient,
  input: z.infer<typeof getMrDiffVersionFileSchema>,
): Promise<McpToolResult> {
  const current = await currentRevision(client, input);
  if (current.error) return current.error;
  if (!current.value || current.value.diff_version_id !== input.diffVersionId)
    return toMcpError(createError('STALE_REVIEW', 'Selected diff version is not current'));
  const path = `projects/${encodeURIComponent(input.projectId)}/merge_requests/${input.mrIid}/versions/${input.diffVersionId}`;
  const detail = await client.request<GitLabMRDiffVersionDetail>(path);
  if (!detail.ok) return toMcpError(detail.error);
  const matches = detail.value.diffs?.filter(
    (file) => file.old_path === input.oldPath && file.new_path === input.newPath,
  );
  if (
    detail.value.id !== input.diffVersionId ||
    detail.value.base_commit_sha !== current.value.base_sha ||
    detail.value.start_commit_sha !== current.value.start_sha ||
    detail.value.head_commit_sha !== current.value.head_sha ||
    matches?.length !== 1 ||
    matches[0]?.collapsed ||
    matches[0]?.too_large ||
    typeof matches[0]?.diff !== 'string' ||
    matches[0].diff.length > 250_000
  )
    return toMcpError(
      createError('DIFF_FILE_UNAVAILABLE', 'Diff file or revision cannot be verified'),
    );
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          project_id: current.value.project_id,
          mr_iid: current.value.mr_iid,
          diff_version_id: detail.value.id,
          base_sha: detail.value.base_commit_sha,
          start_sha: detail.value.start_commit_sha,
          head_sha: detail.value.head_commit_sha,
          old_path: input.oldPath,
          new_path: input.newPath,
          diff: matches[0].diff,
        }),
      },
    ],
  };
}

export async function getMrDiscussion(
  client: GitLabClient,
  input: z.infer<typeof getMrDiscussionSchema>,
): Promise<McpToolResult> {
  const result = await client.request<{ id: string; notes: unknown[] }>(
    `projects/${encodeURIComponent(input.projectId)}/merge_requests/${input.mrIid}/discussions/${encodeURIComponent(input.discussionId)}`,
  );
  if (!result.ok) return toMcpError(result.error);
  if (
    result.value.id !== input.discussionId ||
    !Array.isArray(result.value.notes) ||
    !result.value.notes.length
  )
    return toMcpError(
      createError('DISCUSSION_UNAVAILABLE', 'Discussion identity or notes are incomplete'),
    );
  return { content: [{ type: 'text', text: JSON.stringify(result.value) }] };
}

export async function createMrInlineDiscussion(
  client: GitLabClient,
  input: z.infer<typeof createMrInlineDiscussionSchema>,
): Promise<McpToolResult> {
  if (!input.confirm)
    return toMcpError(createError('CONFIRMATION_REQUIRED', 'Explicit confirmation is required'));
  const expected = input.expectedRevision;
  if (
    input.position.base_sha !== expected.base_sha ||
    input.position.start_sha !== expected.start_sha ||
    input.position.head_sha !== expected.head_sha
  )
    return toMcpError(createError('STALE_REVIEW', 'Position SHAs disagree with expected revision'));
  const current = await currentRevision(client, input);
  if (current.error) return current.error;
  if (
    !current.value ||
    Object.entries(expected).some(
      ([key, value]) => current.value?.[key as keyof typeof current.value] !== value,
    )
  )
    return toMcpError(createError('STALE_REVIEW', 'MR revision changed before inline POST'));
  const result = await client.request<{ id: string; notes: Array<{ id: number; body: string }> }>(
    `projects/${encodeURIComponent(input.projectId)}/merge_requests/${input.mrIid}/discussions`,
    { method: 'POST', body: JSON.stringify({ body: input.body, position: input.position }) },
    0,
  );
  if (!result.ok) return toMcpError(result.error);
  if (
    typeof result.value.id !== 'string' ||
    !result.value.id ||
    !Array.isArray(result.value.notes) ||
    result.value.notes.length < 1 ||
    result.value.notes[0]?.body !== input.body ||
    !Number.isInteger(result.value.notes[0]?.id)
  )
    return toMcpError(
      createError('UNKNOWN_POST_OUTCOME', 'POST response cannot prove the created discussion'),
    );
  return { content: [{ type: 'text', text: JSON.stringify(result.value) }] };
}
