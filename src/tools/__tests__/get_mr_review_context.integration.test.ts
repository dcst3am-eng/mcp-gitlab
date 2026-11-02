import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitLabClient } from '../../gitlab/client.js';
import { getMrReviewContext } from '../get_mr_review_context.js';

const sha = 'a'.repeat(40);
const version = {
  id: 10,
  base_commit_sha: sha,
  start_commit_sha: sha,
  head_commit_sha: sha,
  state: 'collected',
  created_at: '2026-10-28T09:00:00Z',
};
const note = (id: number) => ({
  id,
  body: `note ${id}`,
  author: { id: 3, name: 'Developer', username: 'dev' },
  created_at: '2026-10-28T09:00:00Z',
  updated_at: '2026-10-28T09:00:00Z',
  resolvable: true,
  resolved: false,
});

function respond(data: unknown, nextPage = ''): Response {
  return new Response(JSON.stringify(data), { status: 200, headers: { 'X-Next-Page': nextPage } });
}

describe('get_mr_review_context with the real paginated client', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('returns every discussion and reply across GitLab pages', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: string) => {
        const url = new URL(request);
        calls.push(url.toString());
        if (url.pathname.endsWith('/versions/10'))
          return respond({ ...version, real_size: '0', diffs: [] });
        if (url.pathname.endsWith('/versions')) return respond([version]);
        if (url.pathname.endsWith('/commits')) return respond([{ id: sha, parent_ids: [] }]);
        if (url.pathname.endsWith('/discussions')) {
          if (url.searchParams.get('page') === '2')
            return respond([{ id: 'thread-2', individual_note: false, notes: [note(2), note(3)] }]);
          return respond([{ id: 'thread-1', individual_note: false, notes: [note(1)] }], '2');
        }
        if (url.pathname.includes('/repository/branches/')) return respond({ commit: { id: sha } });
        if (url.pathname.endsWith('/changes')) return respond({ overflow: false });
        if (url.pathname.endsWith('/merge_requests/7'))
          return respond({
            project_id: 1,
            iid: 7,
            source_branch: 'feature',
            target_branch: 'iss_master_rev',
            sha,
          });
        throw new Error(`unexpected URL ${url}`);
      }),
    );

    const result = await getMrReviewContext(
      new GitLabClient({
        token: 'test',
        baseUrl: 'https://gitlab.example/api/v4',
        allowedOrigin: 'https://gitlab.example',
      }),
      { projectId: '1', mrIid: 7 },
    );
    expect(result.isError).toBeUndefined();
    const context = JSON.parse(result.content[0]!.text);
    expect(context.discussions.map((discussion: { id: string }) => discussion.id)).toEqual([
      'thread-1',
      'thread-2',
    ]);
    expect(context.discussions[1].notes.map((reply: { id: number }) => reply.id)).toEqual([2, 3]);
    expect(calls.some((url) => url.includes('/discussions?') && url.includes('page=2'))).toBe(true);
  });

  it('does not return a partial context when a later discussion page is forbidden', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: string) => {
        const url = new URL(request);
        if (url.pathname.endsWith('/versions/10'))
          return respond({ ...version, real_size: '0', diffs: [] });
        if (url.pathname.endsWith('/versions')) return respond([version]);
        if (url.pathname.endsWith('/commits')) return respond([]);
        if (url.pathname.endsWith('/discussions')) {
          if (url.searchParams.get('page') === '2')
            return new Response('forbidden', { status: 403 });
          return respond([{ id: 'thread-1', individual_note: false, notes: [note(1)] }], '2');
        }
        if (url.pathname.endsWith('/merge_requests/7'))
          return respond({
            project_id: 1,
            iid: 7,
            source_branch: 'feature',
            target_branch: 'iss_master_rev',
            sha,
          });
        throw new Error(`unexpected URL ${url}`);
      }),
    );

    const result = await getMrReviewContext(
      new GitLabClient({
        token: 'test',
        baseUrl: 'https://gitlab.example/api/v4',
        allowedOrigin: 'https://gitlab.example',
      }),
      { projectId: '1', mrIid: 7 },
    );
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Failed to fetch page: 403');
  });

  it('does not claim complete context when a historical version lacks a SHA', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: string) => {
        const url = new URL(request);
        if (url.pathname.endsWith('/versions/10'))
          return respond({ ...version, real_size: '0', diffs: [] });
        if (url.pathname.endsWith('/versions'))
          return respond([
            version,
            {
              ...version,
              id: 9,
              head_commit_sha: null,
            },
          ]);
        if (url.pathname.endsWith('/commits')) return respond([]);
        if (url.pathname.endsWith('/discussions')) return respond([]);
        if (url.pathname.includes('/repository/branches/')) return respond({ commit: { id: sha } });
        if (url.pathname.endsWith('/changes')) return respond({ overflow: false });
        if (url.pathname.endsWith('/merge_requests/7'))
          return respond({
            project_id: 1,
            iid: 7,
            source_branch: 'feature',
            target_branch: 'iss_master_rev',
            sha,
          });
        throw new Error(`unexpected URL ${url}`);
      }),
    );

    const result = await getMrReviewContext(
      new GitLabClient({
        token: 'test',
        baseUrl: 'https://gitlab.example/api/v4',
        allowedOrigin: 'https://gitlab.example',
      }),
      { projectId: '1', mrIid: 7 },
    );
    expect(result.isError).toBe(true);
  });

  it('does not claim complete context when a discussion has no stable ID', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: string) => {
        const url = new URL(request);
        if (url.pathname.endsWith('/versions/10'))
          return respond({ ...version, real_size: '0', diffs: [] });
        if (url.pathname.endsWith('/versions')) return respond([version]);
        if (url.pathname.endsWith('/commits')) return respond([]);
        if (url.pathname.endsWith('/discussions'))
          return respond([
            {
              individual_note: false,
              notes: [note(1)],
            },
          ]);
        if (url.pathname.includes('/repository/branches/')) return respond({ commit: { id: sha } });
        if (url.pathname.endsWith('/changes')) return respond({ overflow: false });
        if (url.pathname.endsWith('/merge_requests/7'))
          return respond({
            project_id: 1,
            iid: 7,
            source_branch: 'feature',
            target_branch: 'iss_master_rev',
            sha,
          });
        throw new Error(`unexpected URL ${url}`);
      }),
    );

    const result = await getMrReviewContext(
      new GitLabClient({
        token: 'test',
        baseUrl: 'https://gitlab.example/api/v4',
        allowedOrigin: 'https://gitlab.example',
      }),
      { projectId: '1', mrIid: 7 },
    );
    expect(result.isError).toBe(true);
  });

  it('returns an error instead of silently truncating a large discussion', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: string) => {
        const url = new URL(request);
        if (url.pathname.endsWith('/versions/10'))
          return respond({ ...version, real_size: '0', diffs: [] });
        if (url.pathname.endsWith('/versions')) return respond([version]);
        if (url.pathname.endsWith('/commits')) return respond([]);
        if (url.pathname.endsWith('/discussions'))
          return respond([
            {
              id: 'thread-1',
              individual_note: false,
              notes: [{ ...note(1), body: 'x'.repeat(200_000) }],
            },
          ]);
        if (url.pathname.includes('/repository/branches/')) return respond({ commit: { id: sha } });
        if (url.pathname.endsWith('/changes')) return respond({ overflow: false });
        if (url.pathname.endsWith('/merge_requests/7'))
          return respond({
            project_id: 1,
            iid: 7,
            source_branch: 'feature',
            target_branch: 'iss_master_rev',
            sha,
          });
        throw new Error(`unexpected URL ${url}`);
      }),
    );

    const result = await getMrReviewContext(
      new GitLabClient({
        token: 'test',
        baseUrl: 'https://gitlab.example/api/v4',
        allowedOrigin: 'https://gitlab.example',
      }),
      { projectId: '1', mrIid: 7 },
    );
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('exceeds the MCP response limit');
    expect(result.content[0]!.text.length).toBeLessThan(1_000);
  });
});
