import { z } from 'zod';
import { type GitLabClient } from '../gitlab/client.js';
import {
  type GitLabMR,
  type GitLabMRDiffVersion,
  type GitLabMRDiffVersionDetail,
  type GitLabCommit,
  type GitLabDiscussion,
  type GitLabBranch,
} from '../gitlab/types.js';
import { createError, toMcpError, type McpToolResult } from '../utils/errors.js';

export const getMrReviewContextSchema = z.object({
  projectId: z.string().min(1).describe('The project ID or full path'),
  mrIid: z.number().int().positive().describe('The merge request IID'),
  diffVersionId: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Select a historical diff version; defaults to the latest'),
});

export type GetMrReviewContextInput = z.infer<typeof getMrReviewContextSchema>;

const FULL_SHA = /^[0-9a-f]{40}$/;
const hasFullVersionShas = (version: GitLabMRDiffVersion): boolean =>
  FULL_SHA.test(version.base_commit_sha) &&
  FULL_SHA.test(version.start_commit_sha) &&
  FULL_SHA.test(version.head_commit_sha);

const hasStableDiscussion = (discussion: GitLabDiscussion): boolean =>
  typeof discussion.id === 'string' &&
  discussion.id.length > 0 &&
  typeof discussion.individual_note === 'boolean' &&
  Array.isArray(discussion.notes) &&
  discussion.notes.length > 0 &&
  discussion.notes.every(
    (note) =>
      Number.isInteger(note.id) &&
      typeof note.body === 'string' &&
      Number.isInteger(note.author?.id) &&
      typeof note.author?.username === 'string' &&
      typeof note.author?.name === 'string' &&
      typeof note.created_at === 'string' &&
      typeof note.resolvable === 'boolean',
  );

export async function getMrReviewContext(
  client: GitLabClient,
  input: GetMrReviewContextInput,
  responseLimit = 200_000,
): Promise<McpToolResult> {
  const startedAt = new Date().toISOString();
  const path = `projects/${encodeURIComponent(input.projectId)}/merge_requests/${input.mrIid}`;
  const mr = await client.request<GitLabMR>(path);
  if (!mr.ok) return toMcpError(mr.error);
  if (
    !Number.isInteger(mr.value.project_id) ||
    mr.value.iid !== input.mrIid ||
    typeof mr.value.source_branch !== 'string' ||
    !mr.value.source_branch ||
    typeof mr.value.target_branch !== 'string' ||
    !mr.value.target_branch
  ) {
    return toMcpError(
      createError('MR_METADATA_UNAVAILABLE', 'MR identity or branch metadata is incomplete'),
    );
  }

  const versions = await client.fetchAll<GitLabMRDiffVersion>(`${path}/versions`);
  if (!versions.ok) return toMcpError(versions.error);
  if (
    !versions.value.every(
      (item) =>
        Number.isInteger(item.id) &&
        hasFullVersionShas(item) &&
        typeof item.created_at === 'string',
    )
  ) {
    return toMcpError(
      createError(
        'MR_REVISION_UNAVAILABLE',
        'MR diff history contains incomplete version metadata',
      ),
    );
  }
  const selected =
    input.diffVersionId === undefined
      ? versions.value[0]
      : versions.value.find((version) => version.id === input.diffVersionId);
  if (!selected)
    return toMcpError(
      createError('MR_VERSION_UNAVAILABLE', 'Requested MR diff version is unavailable'),
    );
  if (!hasFullVersionShas(selected)) {
    return toMcpError(
      createError(
        'MR_REVISION_UNAVAILABLE',
        'Selected MR diff version has missing or invalid full SHAs',
      ),
    );
  }

  const version = await client.request<GitLabMRDiffVersionDetail>(
    `${path}/versions/${selected.id}`,
  );
  if (!version.ok) return toMcpError(version.error);
  if (
    version.value.id !== selected.id ||
    !hasFullVersionShas(version.value) ||
    version.value.base_commit_sha !== selected.base_commit_sha ||
    version.value.start_commit_sha !== selected.start_commit_sha ||
    version.value.head_commit_sha !== selected.head_commit_sha ||
    !Array.isArray(version.value.diffs)
  ) {
    return toMcpError(
      createError(
        'MR_VERSION_MISMATCH',
        'MR diff version detail is missing or disagrees with version history',
      ),
    );
  }

  const commits = await client.fetchAll<GitLabCommit>(`${path}/commits`);
  if (!commits.ok) return toMcpError(commits.error);
  if (
    !commits.value.every(
      (item) =>
        FULL_SHA.test(item.id) &&
        Array.isArray(item.parent_ids) &&
        item.parent_ids.every((parent) => FULL_SHA.test(parent)),
    )
  ) {
    return toMcpError(
      createError('MR_COMMITS_INCOMPLETE', 'MR commit list contains incomplete SHA metadata'),
    );
  }
  const discussions = await client.fetchAll<GitLabDiscussion>(`${path}/discussions`);
  if (!discussions.ok) return toMcpError(discussions.error);
  if (!discussions.value.every(hasStableDiscussion)) {
    return toMcpError(
      createError(
        'MR_DISCUSSIONS_INCOMPLETE',
        'MR discussion or note lacks a stable ID or required metadata',
      ),
    );
  }
  const branch = await client.request<GitLabBranch>(
    `projects/${encodeURIComponent(input.projectId)}/repository/branches/${encodeURIComponent(mr.value.target_branch)}`,
  );
  if (!branch.ok) return toMcpError(branch.error);
  if (!FULL_SHA.test(mr.value.sha) || !FULL_SHA.test(branch.value.commit?.id)) {
    return toMcpError(
      createError('MR_REVISION_UNAVAILABLE', 'Current MR or target branch has no full HEAD SHA'),
    );
  }

  let overflow = version.value.state === 'overflow';
  let overflowUnknown = false;
  if (selected.id === versions.value[0]?.id) {
    const changes = await client.request<{ overflow: boolean }>(`${path}/changes`);
    if (!changes.ok) return toMcpError(changes.error);
    if (typeof changes.value.overflow === 'boolean') overflow = changes.value.overflow;
    else overflowUnknown = true;
  }

  const diffFiles = version.value.diffs;
  const expectedFiles = Number(version.value.real_size);
  const reasons: string[] = [];
  if (version.value.state !== 'collected') reasons.push(`version_${version.value.state}`);
  if (overflow) reasons.push('overflow');
  if (overflowUnknown) reasons.push('overflow_unknown');
  if (diffFiles.some((file) => file.collapsed)) reasons.push('collapsed');
  if (diffFiles.some((file) => file.too_large)) reasons.push('too_large');
  if (
    diffFiles.some(
      (file) => typeof file.collapsed !== 'boolean' || typeof file.too_large !== 'boolean',
    )
  )
    reasons.push('diff_flags_missing');
  if (!Number.isInteger(expectedFiles) || expectedFiles !== diffFiles.length)
    reasons.push('file_count_mismatch');

  const context = {
    schema_version: 1,
    project_id: mr.value.project_id,
    mr_iid: mr.value.iid,
    source_branch: mr.value.source_branch,
    target_branch: mr.value.target_branch,
    diff_version: {
      id: version.value.id,
      base_sha: version.value.base_commit_sha,
      target_sha: version.value.start_commit_sha,
      head_sha: version.value.head_commit_sha,
      state: version.value.state,
      created_at: version.value.created_at,
    },
    current: {
      mr_head_sha: mr.value.sha,
      target_head_sha: branch.value.commit.id,
      observed_at: new Date().toISOString(),
    },
    versions: versions.value.map((item) => ({
      id: item.id,
      base_sha: item.base_commit_sha,
      target_sha: item.start_commit_sha,
      head_sha: item.head_commit_sha,
      state: item.state,
      created_at: item.created_at,
    })),
    commits: commits.value.map((item) => ({ id: item.id, parent_ids: item.parent_ids })),
    diff: {
      complete: reasons.length === 0,
      overflow,
      reasons,
      expected_files: Number.isInteger(expectedFiles) ? expectedFiles : null,
      returned_files: diffFiles.length,
      files: diffFiles.map((file) => ({
        old_path: file.old_path,
        new_path: file.new_path,
        collapsed: file.collapsed,
        too_large: file.too_large,
      })),
    },
    discussions: discussions.value.map((discussion) => ({
      id: discussion.id,
      individual_note: discussion.individual_note,
      notes: discussion.notes.map((note) => ({
        id: note.id,
        body: note.body,
        author: note.author,
        created_at: note.created_at,
        updated_at: note.updated_at ?? note.created_at,
        resolvable: note.resolvable,
        resolved: note.resolved ?? null,
      })),
    })),
    retrieval: {
      source: 'gitlab-reviewer-mcp',
      started_at: startedAt,
      finished_at: new Date().toISOString(),
    },
  };
  const text = JSON.stringify(context);
  if (text.length > responseLimit) {
    return toMcpError(
      createError(
        'MR_CONTEXT_TOO_LARGE',
        'MR review context exceeds the MCP response limit; no partial context returned',
      ),
    );
  }
  return { content: [{ type: 'text', text }] };
}
