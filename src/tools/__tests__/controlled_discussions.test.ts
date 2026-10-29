import { describe, it, expect, vi } from 'vitest';
import { GitLabClient } from '../../gitlab/client.js';
import { success } from '../../utils/errors.js';
import {
  createMrInlineDiscussion,
  getGitLabWriteContext,
  getMrDiffVersionFile,
  getMrDiscussion,
} from '../controlled_discussions.js';

vi.mock('../../gitlab/client.js');

const sha = (letter: string) => letter.repeat(40);
const expectedRevision = {
  base_sha: sha('a'),
  start_sha: sha('b'),
  head_sha: sha('c'),
  target_branch_head_sha: sha('d'),
  diff_version_id: 10,
};
const position = {
  position_type: 'text' as const,
  base_sha: sha('a'),
  start_sha: sha('b'),
  head_sha: sha('c'),
  old_path: 'old.vue',
  new_path: 'new.vue',
  new_line: 2,
};

function fixture() {
  const client = new GitLabClient() as unknown as GitLabClient;
  vi.mocked(client.fetchAll).mockResolvedValue(
    success([
      {
        id: 10,
        base_commit_sha: sha('a'),
        start_commit_sha: sha('b'),
        head_commit_sha: sha('c'),
        state: 'collected',
      },
    ]),
  );
  vi.mocked(client.request).mockImplementation(async (path, options) => {
    if (path === 'user') return success({ id: 83, state: 'active', locked: false });
    if (path.endsWith('/members/all/83'))
      return success({ id: 83, state: 'active', access_level: 40 });
    if (path.endsWith('/merge_requests/7'))
      return success({ project_id: 1, iid: 7, target_branch: 'master', sha: sha('c') });
    if (path.includes('/repository/branches/')) return success({ commit: { id: sha('d') } });
    if (path.endsWith('/versions/10'))
      return success({
        id: 10,
        base_commit_sha: sha('a'),
        start_commit_sha: sha('b'),
        head_commit_sha: sha('c'),
        diffs: [
          {
            old_path: 'old.vue',
            new_path: 'new.vue',
            diff: '@@ -1 +1 @@\n-a\n+b',
            collapsed: false,
            too_large: false,
          },
        ],
      });
    if (path.endsWith('/discussions/discussion-1'))
      return success({ id: 'discussion-1', notes: [{ id: 100 }] });
    if (path.endsWith('/discussions') && options?.method === 'POST')
      return success({ id: 'discussion-1', notes: [{ id: 100, body: 'Check this' }] });
    throw new Error(`unexpected ${path}`);
  });
  return client;
}

describe('controlled MR discussions', () => {
  it('reads current token, effective membership and revision from GitLab', async () => {
    const result = await getGitLabWriteContext(fixture(), { projectId: '1', mrIid: 7 });
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({
      source: 'gitlab-api',
      project_id: 1,
      user: { id: 83 },
      membership: { access_level: 40 },
      revision: expectedRevision,
    });
  });

  it('reads an addressed patch and discussion without fallback', async () => {
    const client = fixture();
    const patch = await getMrDiffVersionFile(client, {
      projectId: '1',
      mrIid: 7,
      diffVersionId: 10,
      oldPath: 'old.vue',
      newPath: 'new.vue',
    });
    expect(JSON.parse(patch.content[0]!.text).diff).toContain('@@');
    const discussion = await getMrDiscussion(client, {
      projectId: '1',
      mrIid: 7,
      discussionId: 'discussion-1',
    });
    expect(JSON.parse(discussion.content[0]!.text).notes[0].id).toBe(100);
  });

  it('posts once to discussions with complete position and zero transport retries', async () => {
    const client = fixture();
    const result = await createMrInlineDiscussion(client, {
      projectId: '1',
      mrIid: 7,
      body: 'Check this',
      position,
      expectedRevision,
      confirm: true,
    });
    expect(result.isError).toBeUndefined();
    const post = vi
      .mocked(client.request)
      .mock.calls.filter(
        ([path, options]) => path.endsWith('/discussions') && options?.method === 'POST',
      );
    expect(post).toHaveLength(1);
    expect(post[0]?.[2]).toBe(0);
    expect(JSON.parse(post[0]![1]!.body as string).position).toEqual(position);
  });

  it('blocks stale revision and absent confirmation before POST', async () => {
    const client = fixture();
    const stale = await createMrInlineDiscussion(client, {
      projectId: '1',
      mrIid: 7,
      body: 'Check this',
      position,
      expectedRevision: { ...expectedRevision, target_branch_head_sha: sha('e') },
      confirm: true,
    });
    expect(stale.isError).toBe(true);
    const denied = await createMrInlineDiscussion(client, {
      projectId: '1',
      mrIid: 7,
      body: 'Check this',
      position,
      expectedRevision,
      confirm: false,
    });
    expect(denied.isError).toBe(true);
    expect(
      vi
        .mocked(client.request)
        .mock.calls.filter(
          ([path, options]) => path.endsWith('/discussions') && options?.method === 'POST',
        ),
    ).toHaveLength(0);
  });
});
