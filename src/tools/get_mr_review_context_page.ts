import { createHash } from 'node:crypto';
import { z } from 'zod';
import { type GitLabClient } from '../gitlab/client.js';
import { type GitLabMR, type GitLabBranch } from '../gitlab/types.js';
import { createError, toMcpError, type McpToolResult } from '../utils/errors.js';
import { getMrReviewContext } from './get_mr_review_context.js';

const sections = ['summary', 'versions', 'commits', 'diff', 'discussions'] as const;
type Section = (typeof sections)[number];

export const getMrReviewContextPageSchema = z.object({
  projectId: z.string().min(1),
  mrIid: z.number().int().positive(),
  diffVersionId: z.number().int().positive().optional(),
  section: z.enum(sections).default('summary'),
  discussionId: z.string().min(1).optional(),
  filePath: z.string().min(1).optional(),
  maxChars: z.number().int().min(2_000).max(200_000).default(50_000),
  cursor: z.string().max(2_000).optional(),
});
export type GetMrReviewContextPageInput = z.infer<typeof getMrReviewContextPageSchema>;

interface Cursor {
  v: 1;
  projectId: string;
  mrIid: number;
  versionId: number;
  section: Section;
  discussionId?: string;
  filePath?: string;
  sourceSha: string;
  targetSha: string;
  digest: string;
  offset: number;
}

function parseCursor(value: string): Cursor | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    const c = parsed as Partial<Cursor>;
    if (
      c.v !== 1 ||
      typeof c.projectId !== 'string' ||
      !Number.isInteger(c.mrIid) ||
      !Number.isInteger(c.versionId) ||
      !sections.includes(c.section as Section) ||
      (c.discussionId !== undefined && typeof c.discussionId !== 'string') ||
      (c.filePath !== undefined && typeof c.filePath !== 'string') ||
      typeof c.sourceSha !== 'string' ||
      typeof c.targetSha !== 'string' ||
      typeof c.digest !== 'string' ||
      typeof c.offset !== 'number' ||
      !Number.isSafeInteger(c.offset) ||
      c.offset < 0
    )
      return null;
    return c as Cursor;
  } catch {
    return null;
  }
}

function stamp(sourceSha: string, targetSha: string) {
  return { source_sha: sourceSha, target_sha: targetSha };
}

export async function getMrReviewContextPage(
  client: GitLabClient,
  input: GetMrReviewContextPageInput,
): Promise<McpToolResult> {
  const cursor = input.cursor ? parseCursor(input.cursor) : null;
  if (input.cursor && !cursor)
    return toMcpError(createError('MR_CURSOR_INVALID', 'Invalid review context cursor'));
  if (
    (input.discussionId && input.section !== 'discussions') ||
    (input.filePath && input.section !== 'diff') ||
    (input.discussionId && input.filePath)
  ) {
    return toMcpError(
      createError('MR_SELECTOR_INVALID', 'Selector does not match the requested section'),
    );
  }
  if (
    cursor &&
    (cursor.projectId !== input.projectId ||
      cursor.mrIid !== input.mrIid ||
      cursor.section !== input.section ||
      cursor.discussionId !== input.discussionId ||
      cursor.filePath !== input.filePath ||
      (input.diffVersionId !== undefined && input.diffVersionId !== cursor.versionId))
  ) {
    return toMcpError(
      createError(
        'MR_CURSOR_INVALID',
        'Cursor does not match the requested MR, section, or version',
      ),
    );
  }
  const path = `projects/${encodeURIComponent(input.projectId)}/merge_requests/${input.mrIid}`;
  const firstMr = await client.request<GitLabMR>(path);
  if (!firstMr.ok) return toMcpError(firstMr.error);
  if (!firstMr.value.target_branch || !firstMr.value.sha) {
    return toMcpError(createError('MR_REVISION_UNAVAILABLE', 'Current MR revision is unavailable'));
  }
  const branchPath = `projects/${encodeURIComponent(input.projectId)}/repository/branches/${encodeURIComponent(firstMr.value.target_branch)}`;
  const firstBranch = await client.request<GitLabBranch>(branchPath);
  if (!firstBranch.ok) return toMcpError(firstBranch.error);
  if (!firstBranch.value.commit?.id) {
    return toMcpError(
      createError('MR_REVISION_UNAVAILABLE', 'Current target revision is unavailable'),
    );
  }
  const first = stamp(firstMr.value.sha, firstBranch.value.commit.id);
  if (cursor && (cursor.sourceSha !== first.source_sha || cursor.targetSha !== first.target_sha)) {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            schema_version: 1,
            snapshot_status: 'inconsistent',
            source_complete: false,
            section_complete: false,
            next_cursor: null,
            reason: 'head_changed',
            expected: stamp(cursor.sourceSha, cursor.targetSha),
            observed: first,
          }),
        },
      ],
    };
  }

  // The legacy tool retains its 200k response cap. This internal call serializes the
  // complete v1 context for one selected section; only bounded fragments leave MCP.
  const legacy = await getMrReviewContext(
    client,
    {
      projectId: input.projectId,
      mrIid: input.mrIid,
      diffVersionId: cursor?.versionId ?? input.diffVersionId,
    },
    Number.MAX_SAFE_INTEGER,
  );
  if (legacy.isError) return legacy;
  const legacyText = legacy.content[0]?.text;
  if (!legacyText)
    return toMcpError(createError('MR_CONTEXT_UNAVAILABLE', 'Legacy context returned no data'));
  const context = JSON.parse(legacyText) as Record<string, unknown>;
  const current = context.current as {
    mr_head_sha: string;
    target_head_sha: string;
  };
  const version = context.diff_version as { id: number };
  const lastMr = await client.request<GitLabMR>(path);
  if (!lastMr.ok) return toMcpError(lastMr.error);
  const lastBranch = await client.request<GitLabBranch>(branchPath);
  if (!lastBranch.ok) return toMcpError(lastBranch.error);
  const last = stamp(lastMr.value.sha, lastBranch.value.commit?.id);
  if (
    first.source_sha !== current.mr_head_sha ||
    first.target_sha !== current.target_head_sha ||
    first.source_sha !== last.source_sha ||
    first.target_sha !== last.target_sha ||
    firstMr.value.target_branch !== lastMr.value.target_branch
  ) {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            schema_version: 1,
            snapshot_status: 'inconsistent',
            source_complete: false,
            section_complete: false,
            next_cursor: null,
            reason: 'head_changed_during_read',
            expected: first,
            observed: last,
          }),
        },
      ],
    };
  }
  if (cursor && version.id !== cursor.versionId) {
    return toMcpError(createError('MR_VERSION_MISMATCH', 'Selected diff version changed'));
  }
  const diff = context.diff as {
    complete: boolean;
    reasons: string[];
    expected_files: number | null;
    returned_files: number;
  };
  let payload: unknown;
  switch (input.section) {
    case 'summary':
      payload = {
        project_id: context.project_id,
        mr_iid: context.mr_iid,
        source_branch: context.source_branch,
        target_branch: context.target_branch,
        diff_version: context.diff_version,
        current: first,
        counts: {
          versions: (context.versions as unknown[]).length,
          commits: (context.commits as unknown[]).length,
          discussions: (context.discussions as unknown[]).length,
          diff_files: diff.returned_files,
        },
        diff: {
          complete: diff.complete,
          reasons: diff.reasons,
          expected_files: diff.expected_files,
          returned_files: diff.returned_files,
        },
      };
      break;
    case 'versions':
      payload = context.versions;
      break;
    case 'commits':
      payload = context.commits;
      break;
    case 'diff':
      if (input.filePath) {
        const selectedFile = (
          context.diff as {
            files: Array<{ old_path: string; new_path: string }>;
          }
        ).files.filter(
          (file) => file.old_path === input.filePath || file.new_path === input.filePath,
        );
        if (selectedFile.length === 0)
          return toMcpError(
            createError('MR_FILE_UNAVAILABLE', 'File is absent from the selected diff version'),
          );
        payload = { ...(context.diff as object), files: selectedFile };
      } else payload = context.diff;
      break;
    case 'discussions':
      if (input.discussionId) {
        payload = (context.discussions as Array<{ id: string }>).find(
          (item) => item.id === input.discussionId,
        );
        if (!payload)
          return toMcpError(createError('MR_DISCUSSION_UNAVAILABLE', 'Discussion is unavailable'));
      } else payload = context.discussions;
      break;
  }
  const serialized = JSON.stringify(payload);
  const digest = createHash('sha256').update(serialized).digest('hex');
  if (cursor && cursor.digest !== digest) {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            schema_version: 1,
            snapshot_status: 'inconsistent',
            source_complete: false,
            section_complete: false,
            next_cursor: null,
            reason: 'section_changed',
            section: input.section,
            discussionId: input.discussionId,
            filePath: input.filePath,
            diff_version_id: version.id,
          }),
        },
      ],
    };
  }
  const offset = cursor?.offset ?? 0;
  if (offset >= serialized.length && offset !== 0) {
    return toMcpError(
      createError('MR_CURSOR_INVALID', 'Cursor offset is outside the selected section'),
    );
  }
  const sourceComplete = diff.complete;
  const envelope = (end: number) => {
    const next: Cursor | null =
      end < serialized.length
        ? {
            v: 1,
            projectId: input.projectId,
            mrIid: input.mrIid,
            versionId: version.id,
            section: input.section,
            discussionId: input.discussionId,
            filePath: input.filePath,
            sourceSha: first.source_sha,
            targetSha: first.target_sha,
            digest,
            offset: end,
          }
        : null;
    return JSON.stringify({
      schema_version: 1,
      section: input.section,
      selector: {
        discussion_id: input.discussionId ?? null,
        file_path: input.filePath ?? null,
      },
      diff_version_id: version.id,
      snapshot: first,
      snapshot_status: 'consistent',
      source_complete: sourceComplete,
      source_reasons: diff.reasons,
      section_complete: next === null,
      fragment_encoding: 'json-text',
      fragment_offset: offset,
      fragment_total_chars: serialized.length,
      fragment: serialized.slice(offset, end),
      next_cursor: next ? Buffer.from(JSON.stringify(next)).toString('base64url') : null,
    });
  };
  let low = offset + 1;
  let high = serialized.length;
  let best: string | null = null;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = envelope(mid);
    if (candidate.length <= input.maxChars) {
      best = candidate;
      low = mid + 1;
    } else high = mid - 1;
  }
  if (!best)
    return toMcpError(
      createError(
        'MR_PAGE_LIMIT_TOO_SMALL',
        'Response limit cannot hold one character and metadata',
      ),
    );
  return { content: [{ type: 'text', text: best }] };
}
