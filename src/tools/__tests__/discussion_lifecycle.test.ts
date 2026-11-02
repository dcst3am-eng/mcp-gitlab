import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GitLabClient } from '../../gitlab/client.js';
import { createError, failure, success } from '../../utils/errors.js';
import { createMrDiscussionReply } from '../create_mr_discussion_reply.js';
import { resolveMrDiscussion } from '../resolve_mr_discussion.js';

vi.mock('../../gitlab/client.js');
const head = 'c'.repeat(40);
const expectedRevision = {
  base_sha: 'a'.repeat(40),
  start_sha: 'b'.repeat(40),
  head_sha: head,
  target_branch_head_sha: 'd'.repeat(40),
  diff_version_id: 10,
};
const input = {
  projectId: '1',
  mrIid: 7,
  discussionId: 'existing',
  expectedRevision,
  confirm: true as const,
};
const body = '**F-0001** FIXED_VERIFIED\n\n<!-- UER-RES/v1:state:F-0001 -->';
function fixture(
  options: {
    lostPost?: boolean;
    invisiblePost?: boolean;
    failReadback?: boolean;
    changedHead?: boolean;
    forged?: boolean;
    lostPut?: boolean;
    invisiblePut?: boolean;
  } = {},
) {
  const client = new GitLabClient();
  const notes = [
    {
      id: 100,
      body: 'Original finding',
      author: { id: 83 },
      resolvable: true,
      resolved: false,
    },
  ];
  let posts = 0,
    puts = 0,
    reads = 0;
  vi.mocked(client.fetchAll).mockResolvedValue(
    success([
      {
        id: 10,
        base_commit_sha: expectedRevision.base_sha,
        start_commit_sha: expectedRevision.start_sha,
        head_commit_sha: head,
        state: 'collected',
      },
    ]),
  );
  vi.mocked(client.request).mockImplementation(async (path, request, retries) => {
    if (request?.method === 'POST') {
      expect(path).toBe('projects/1/merge_requests/7/discussions/existing/notes');
      expect(retries).toBe(0);
      posts++;
      const reply = {
        id: 101,
        body,
        author: { id: options.forged ? 99 : 83 },
        resolvable: true,
        resolved: false,
      };
      if (!options.invisiblePost) notes.push(reply);
      return options.lostPost
        ? failure(createError('GITLAB_TIMEOUT_ERROR', 'timeout'))
        : success(reply);
    }
    if (request?.method === 'PUT') {
      expect(path).toBe('projects/1/merge_requests/7/discussions/existing');
      expect(JSON.parse(request.body as string)).toEqual({ resolved: true });
      expect(retries).toBe(0);
      puts++;
      if (!options.invisiblePut)
        notes.forEach((n) => {
          n.resolved = true;
        });
      return options.lostPut
        ? failure(createError('GITLAB_TIMEOUT_ERROR', 'timeout'))
        : success({ id: 'existing', notes });
    }
    if (path === 'user') return success({ id: 83, state: 'active', locked: false });
    if (path.endsWith('/members/all/83'))
      return success({ id: 83, state: 'active', access_level: 40 });
    if (path.endsWith('/merge_requests/7'))
      return success({
        project_id: 1,
        iid: 7,
        target_branch: 'main',
        sha: options.changedHead ? 'e'.repeat(40) : head,
      });
    if (path.includes('/repository/branches/'))
      return success({
        commit: { id: expectedRevision.target_branch_head_sha },
      });
    if (path.endsWith('/discussions/existing')) {
      reads++;
      if (options.failReadback && posts)
        return failure(createError('GITLAB_NETWORK_ERROR', 'unavailable'));
      return success({ id: 'existing', notes: structuredClone(notes) });
    }
    throw new Error(`Unexpected ${path}`);
  });
  return { client, notes, counts: () => ({ posts, puts, reads }) };
}
beforeEach(() => {
  vi.stubEnv('MCP_CAPABILITY_PROFILE', 'discussion_writer');
  vi.stubEnv('GITLAB_DISCUSSION_WRITE_ENABLED', 'true');
});
describe('existing discussion lifecycle', () => {
  it('replies in the existing thread, verifies note ID, resolves and repeats without writes', async () => {
    const f = fixture();
    const reply = await createMrDiscussionReply(f.client, { ...input, body });
    expect(reply.isError).toBeUndefined();
    expect(JSON.parse(reply.content[0]!.text)).toMatchObject({
      id: 101,
      discussion_id: 'existing',
      verified: true,
    });
    const resolved = await resolveMrDiscussion(f.client, input);
    expect(JSON.parse(resolved.content[0]!.text)).toMatchObject({
      id: 'existing',
      resolved: true,
      verified: true,
    });
    expect((await createMrDiscussionReply(f.client, { ...input, body })).isError).toBeUndefined();
    expect((await resolveMrDiscussion(f.client, input)).isError).toBeUndefined();
    expect(f.counts()).toMatchObject({ posts: 1, puts: 1 });
    expect(f.counts().reads).toBeGreaterThanOrEqual(6);
  });
  it.each([createMrDiscussionReply, resolveMrDiscussion])(
    'denies changed HEAD before writing',
    async (fn) => {
      const f = fixture({ changedHead: true });
      expect((await fn(f.client, { ...input, body })).isError).toBe(true);
      expect(f.counts()).toMatchObject({ posts: 0, puts: 0 });
    },
  );
  it.each(['reviewer', 'state_writer', 'review_publisher', 'legacy'])(
    'denies an absent discussion capability in %s',
    async (profile) => {
      vi.stubEnv('MCP_CAPABILITY_PROFILE', profile);
      const f = fixture();
      expect((await createMrDiscussionReply(f.client, { ...input, body })).isError).toBe(true);
      expect((await resolveMrDiscussion(f.client, input)).isError).toBe(true);
      expect(f.counts()).toMatchObject({ posts: 0, puts: 0, reads: 0 });
    },
  );
  it('reconciles a lost POST response before any retry', async () => {
    const f = fixture({ lostPost: true });
    const result = await createMrDiscussionReply(f.client, { ...input, body });
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({
      id: 101,
      verified: true,
    });
    await createMrDiscussionReply(f.client, { ...input, body });
    expect(f.counts().posts).toBe(1);
  });
  it.each([{ lostPost: true, invisiblePost: true }, { failReadback: true }, { forged: true }])(
    'does not claim success without read-after-write proof: %j',
    async (options) => {
      const f = fixture(options);
      expect((await createMrDiscussionReply(f.client, { ...input, body })).isError).toBe(true);
      expect(f.counts().posts).toBe(1);
      expect(f.counts().puts).toBe(0);
    },
  );
  it('reconciles a lost PUT and refuses an unverified resolution', async () => {
    const recovered = fixture({ lostPut: true });
    expect((await resolveMrDiscussion(recovered.client, input)).isError).toBeUndefined();
    expect((await resolveMrDiscussion(recovered.client, input)).isError).toBeUndefined();
    expect(recovered.counts().puts).toBe(1);
    const uncertain = fixture({ invisiblePut: true, lostPut: true });
    expect((await resolveMrDiscussion(uncertain.client, input)).isError).toBe(true);
    expect(uncertain.counts().puts).toBe(1);
  });
  it('rejects a stable marker reused with different content', async () => {
    const f = fixture();
    f.notes.push({
      id: 101,
      body: 'Different content\n<!-- UER-RES/v1:state:F-0001 -->',
      author: { id: 83 },
      resolvable: true,
      resolved: false,
    });
    expect((await createMrDiscussionReply(f.client, { ...input, body })).isError).toBe(true);
    expect(f.counts().posts).toBe(0);
  });
  it('does not write to a missing discussion or without explicit confirmation', async () => {
    const f = fixture();
    vi.mocked(f.client.request).mockResolvedValue(failure(createError('GITLAB_API_ERROR', '404')));
    expect((await createMrDiscussionReply(f.client, { ...input, body })).isError).toBe(true);
    expect((await resolveMrDiscussion(f.client, { ...input, confirm: false })).isError).toBe(true);
    expect(f.counts()).toMatchObject({ posts: 0, puts: 0 });
  });
});

describe('discussion write freshness', () => {
  it('rejects unexpected discussion digest before resolution', async () => {
    const f = fixture();
    const result = await resolveMrDiscussion(f.client, {
      ...input,
      expectedDiscussionSha256: 'f'.repeat(64),
    });
    expect(result.isError).toBe(true);
    expect(f.counts().puts).toBe(0);
  });
  it('rejects a reply arriving during the MR revision read', async () => {
    const f = fixture();
    const normal = vi.mocked(f.client.request).getMockImplementation()!;
    vi.mocked(f.client.request).mockImplementation(async (...args) => {
      const result = await normal(...args);
      if (args[0] === 'user')
        f.notes.push({
          id: 999,
          body: 'new evidence',
          author: { id: 83 },
          resolvable: true,
          resolved: false,
        });
      return result;
    });
    const result = await resolveMrDiscussion(f.client, input);
    expect(result.isError).toBe(true);
    expect(f.counts().puts).toBe(0);
  });
});
