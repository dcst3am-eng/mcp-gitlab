import { describe, it, expect, vi } from 'vitest';
import { GitLabClient } from '../../gitlab/client.js';
import { getMrReviewContext } from '../get_mr_review_context.js';
import { success, failure, createError } from '../../utils/errors.js';

vi.mock('../../gitlab/client.js');

describe('get_mr_review_context', () => {
  it('returns an immutable diff version separately from the live target HEAD', async () => {
    const client = new GitLabClient() as unknown as GitLabClient;
    vi.mocked(client.fetchAll).mockImplementation(async (path) => {
      if (path.endsWith('/versions'))
        return success([
          {
            id: 10,
            base_commit_sha: 'a'.repeat(40),
            start_commit_sha: 'b'.repeat(40),
            head_commit_sha: 'c'.repeat(40),
            state: 'collected',
            created_at: '2026-10-28T09:00:00Z',
          },
        ]);
      if (path.endsWith('/commits'))
        return success([{ id: 'c'.repeat(40), parent_ids: ['a'.repeat(40)] }]);
      if (path.endsWith('/discussions')) return success([]);
      throw new Error(`unexpected path ${path}`);
    });
    vi.mocked(client.request).mockImplementation(async (path) => {
      if (path.endsWith('/merge_requests/7'))
        return success({
          project_id: 1,
          iid: 7,
          source_branch: 'feature',
          target_branch: 'iss_master_rev',
          sha: 'c'.repeat(40),
        });
      if (path.endsWith('/versions/10'))
        return success({
          id: 10,
          base_commit_sha: 'a'.repeat(40),
          start_commit_sha: 'b'.repeat(40),
          head_commit_sha: 'c'.repeat(40),
          state: 'collected',
          created_at: '2026-10-28T09:00:00Z',
          real_size: '1',
          diffs: [
            {
              old_path: 'a.vue',
              new_path: 'a.vue',
              collapsed: false,
              too_large: false,
              diff: '@@ -1 +1 @@',
            },
          ],
        });
      if (path.includes('/repository/branches/'))
        return success({ commit: { id: 'd'.repeat(40) } });
      if (path.endsWith('/changes')) return success({ overflow: false });
      throw new Error(`unexpected path ${path}`);
    });

    const result = await getMrReviewContext(client, { projectId: '1', mrIid: 7 });
    expect(result.isError).toBeUndefined();
    const context = JSON.parse(result.content[0]!.text);
    expect(context.diff_version).toMatchObject({
      id: 10,
      base_sha: 'a'.repeat(40),
      target_sha: 'b'.repeat(40),
      head_sha: 'c'.repeat(40),
    });
    expect(context.current.target_head_sha).toBe('d'.repeat(40));
    expect(context.diff.complete).toBe(true);
    expect(context.discussions).toEqual([]);
  });

  it('rejects a version with a missing full SHA', async () => {
    const client = new GitLabClient() as unknown as GitLabClient;
    const version = {
      id: 10,
      base_commit_sha: 'a'.repeat(40),
      start_commit_sha: '',
      head_commit_sha: 'c'.repeat(40),
      state: 'collected',
      created_at: '2026-10-28T09:00:00Z',
    };
    vi.mocked(client.request).mockImplementation(async (path) => {
      if (path.endsWith('/merge_requests/7'))
        return success({
          project_id: 1,
          iid: 7,
          source_branch: 'feature',
          target_branch: 'iss_master_rev',
          sha: 'c'.repeat(40),
        });
      if (path.endsWith('/versions/10')) return success({ ...version, real_size: '0', diffs: [] });
      if (path.includes('/repository/branches/'))
        return success({ commit: { id: 'a'.repeat(40) } });
      if (path.endsWith('/changes')) return success({ overflow: false });
      throw new Error(`unexpected path ${path}`);
    });
    vi.mocked(client.fetchAll).mockImplementation(async (path) => {
      if (path.endsWith('/versions')) return success([version]);
      if (path.endsWith('/commits') || path.endsWith('/discussions')) return success([]);
      throw new Error(`unexpected path ${path}`);
    });

    const result = await getMrReviewContext(client, { projectId: '1', mrIid: 7 });
    expect(result.isError).toBe(true);
  });

  it('preserves discussion IDs and every reply with resolution state', async () => {
    const client = new GitLabClient() as unknown as GitLabClient;
    const sha = 'a'.repeat(40);
    const version = {
      id: 10,
      base_commit_sha: sha,
      start_commit_sha: sha,
      head_commit_sha: sha,
      state: 'collected',
      created_at: '2026-10-28T09:00:00Z',
    };
    const note = (id: number, resolved: boolean) => ({
      id,
      body: `reply ${id}`,
      author: { id: 3, name: 'Developer', username: 'dev' },
      created_at: '2026-10-28T09:00:00Z',
      updated_at: '2026-10-28T09:00:00Z',
      resolvable: true,
      resolved,
    });
    vi.mocked(client.fetchAll).mockImplementation(async (path) => {
      if (path.endsWith('/versions')) return success([version]);
      if (path.endsWith('/commits')) return success([{ id: sha, parent_ids: [] }]);
      if (path.endsWith('/discussions'))
        return success([
          {
            id: 'stable-thread-id',
            individual_note: false,
            notes: [note(1, false), note(2, false), note(3, true)],
          },
        ]);
      throw new Error(`unexpected path ${path}`);
    });
    vi.mocked(client.request).mockImplementation(async (path) => {
      if (path.endsWith('/merge_requests/7'))
        return success({
          project_id: 1,
          iid: 7,
          source_branch: 'feature',
          target_branch: 'iss_master_rev',
          sha,
        });
      if (path.endsWith('/versions/10')) return success({ ...version, real_size: '0', diffs: [] });
      if (path.includes('/repository/branches/')) return success({ commit: { id: sha } });
      if (path.endsWith('/changes')) return success({ overflow: false });
      throw new Error(`unexpected path ${path}`);
    });

    const result = await getMrReviewContext(client, { projectId: '1', mrIid: 7 });
    const context = JSON.parse(result.content[0]!.text);
    expect(context.discussions[0].id).toBe('stable-thread-id');
    expect(context.discussions[0].notes.map((reply: { id: number }) => reply.id)).toEqual([
      1, 2, 3,
    ]);
    expect(context.discussions[0].notes[2].resolved).toBe(true);
  });

  it('marks a collapsed or oversized diff as incomplete', async () => {
    const client = new GitLabClient() as unknown as GitLabClient;
    const sha = 'a'.repeat(40);
    const version = {
      id: 10,
      base_commit_sha: sha,
      start_commit_sha: sha,
      head_commit_sha: sha,
      state: 'collected',
      created_at: '2026-10-28T09:00:00Z',
    };
    vi.mocked(client.fetchAll).mockImplementation(async (path) => {
      if (path.endsWith('/versions')) return success([version]);
      if (path.endsWith('/commits') || path.endsWith('/discussions')) return success([]);
      throw new Error(`unexpected path ${path}`);
    });
    vi.mocked(client.request).mockImplementation(async (path) => {
      if (path.endsWith('/merge_requests/7'))
        return success({
          project_id: 1,
          iid: 7,
          source_branch: 'feature',
          target_branch: 'iss_master_rev',
          sha,
        });
      if (path.endsWith('/versions/10'))
        return success({
          ...version,
          real_size: '1',
          diffs: [
            { old_path: 'a.vue', new_path: 'a.vue', diff: '', collapsed: true, too_large: true },
          ],
        });
      if (path.includes('/repository/branches/')) return success({ commit: { id: sha } });
      if (path.endsWith('/changes')) return success({ overflow: true });
      throw new Error(`unexpected path ${path}`);
    });

    const result = await getMrReviewContext(client, { projectId: '1', mrIid: 7 });
    const context = JSON.parse(result.content[0]!.text);
    expect(context.diff.complete).toBe(false);
    expect(context.diff.reasons).toEqual(['overflow', 'collapsed', 'too_large']);
  });

  it('keeps rewritten historical versions separate from current MR commits', async () => {
    const client = new GitLabClient() as unknown as GitLabClient;
    const oldHead = '1'.repeat(40);
    const newHead = '2'.repeat(40);
    const base = 'a'.repeat(40);
    const target = 'b'.repeat(40);
    const old = {
      id: 9,
      base_commit_sha: base,
      start_commit_sha: target,
      head_commit_sha: oldHead,
      state: 'collected',
      created_at: '2026-10-27T09:00:00Z',
    };
    const latest = { ...old, id: 10, head_commit_sha: newHead, created_at: '2026-10-28T09:00:00Z' };
    vi.mocked(client.fetchAll).mockImplementation(async (path) => {
      if (path.endsWith('/versions')) return success([latest, old]);
      if (path.endsWith('/commits')) return success([{ id: newHead, parent_ids: [base] }]);
      if (path.endsWith('/discussions')) return success([]);
      throw new Error(`unexpected path ${path}`);
    });
    vi.mocked(client.request).mockImplementation(async (path) => {
      if (path.endsWith('/merge_requests/7'))
        return success({
          project_id: 1,
          iid: 7,
          source_branch: 'feature',
          target_branch: 'iss_master_rev',
          sha: newHead,
        });
      if (path.endsWith('/versions/9')) return success({ ...old, real_size: '0', diffs: [] });
      if (path.includes('/repository/branches/')) return success({ commit: { id: target } });
      throw new Error(`unexpected path ${path}`);
    });

    const result = await getMrReviewContext(client, { projectId: '1', mrIid: 7, diffVersionId: 9 });
    const context = JSON.parse(result.content[0]!.text);
    expect(context.diff_version.head_sha).toBe(oldHead);
    expect(context.current.mr_head_sha).toBe(newHead);
    expect(context.versions.map((version: { id: number }) => version.id)).toEqual([10, 9]);
    expect(context.commits[0].id).toBe(newHead);
  });

  it('reports a missing historical Git diff object as an error', async () => {
    const client = new GitLabClient() as unknown as GitLabClient;
    const sha = 'a'.repeat(40);
    vi.mocked(client.request).mockImplementation(async (path) => {
      if (path.endsWith('/merge_requests/7'))
        return success({
          project_id: 1,
          iid: 7,
          source_branch: 'feature',
          target_branch: 'iss_master_rev',
          sha,
        });
      return failure(createError('GITLAB_API_ERROR', '404 Not Found'));
    });
    vi.mocked(client.fetchAll).mockResolvedValue(
      success([
        {
          id: 9,
          base_commit_sha: sha,
          start_commit_sha: sha,
          head_commit_sha: sha,
          state: 'collected',
          created_at: '2026-10-27T09:00:00Z',
        },
      ]),
    );

    const result = await getMrReviewContext(client, { projectId: '1', mrIid: 7, diffVersionId: 9 });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('404 Not Found');
  });
});
