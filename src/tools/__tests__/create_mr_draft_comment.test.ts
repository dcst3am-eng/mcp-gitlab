import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GitLabClient } from '../../gitlab/client.js';
import { createMrDraftComment } from '../create_mr_draft_comment.js';
import { createError, failure, success } from '../../utils/errors.js';

vi.mock('../../gitlab/client.js');

describe('create_mr_draft_comment', () => {
  let mockClient: GitLabClient;

  beforeEach(() => {
    mockClient = new GitLabClient() as unknown as GitLabClient;
    vi.clearAllMocks();
  });

  it('creates an unpublished MR draft and returns its ID', async () => {
    vi.mocked(mockClient.request).mockResolvedValue(success({ id: 42 }));

    const result = await createMrDraftComment(mockClient, {
      projectId: 'team/repo',
      mrIid: 7,
      body: 'Check the fallback',
      confirm: true,
    });

    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toContain('42');
    expect(result.content[0]!.text).toContain('not published');
    expect(vi.mocked(mockClient.request)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(mockClient.request)).toHaveBeenCalledWith(
      'projects/team%2Frepo/merge_requests/7/draft_notes',
      { method: 'POST', body: JSON.stringify({ note: 'Check the fallback' }) },
      0,
    );
  });

  it('attaches a draft to a changed line using current MR diff references', async () => {
    vi.mocked(mockClient.request)
      .mockResolvedValueOnce(
        success({ diff_refs: { base_sha: 'base', start_sha: 'start', head_sha: 'head' } }),
      )
      .mockResolvedValueOnce(success({ id: 43 }));

    const result = await createMrDraftComment(mockClient, {
      projectId: 'team/repo',
      mrIid: 7,
      body: 'Guard this branch',
      filePath: 'src/new.ts',
      oldPath: 'src/old.ts',
      line: 12,
      confirm: true,
    });

    expect(result.isError).toBeUndefined();
    expect(vi.mocked(mockClient.request)).toHaveBeenNthCalledWith(
      2,
      'projects/team%2Frepo/merge_requests/7/draft_notes',
      {
        method: 'POST',
        body: JSON.stringify({
          note: 'Guard this branch',
          position: {
            base_sha: 'base',
            start_sha: 'start',
            head_sha: 'head',
            old_path: 'src/old.ts',
            new_path: 'src/new.ts',
            position_type: 'text',
            new_line: 12,
          },
        }),
      },
      0,
    );
  });

  it('does not call GitLab without confirmation', async () => {
    const result = await createMrDraftComment(mockClient, {
      projectId: 'p',
      mrIid: 1,
      body: 'Check',
      confirm: false,
    });

    expect(result.isError).toBe(true);
    expect(vi.mocked(mockClient.request)).not.toHaveBeenCalled();
  });

  it('rejects a line without a file instead of saving a general draft', async () => {
    const result = await createMrDraftComment(mockClient, {
      projectId: 'p',
      mrIid: 1,
      body: 'Check this line',
      line: 12,
      confirm: true,
    });

    expect(result.isError).toBe(true);
    expect(vi.mocked(mockClient.request)).not.toHaveBeenCalled();
  });

  it('does not create an unanchored draft when diff references are unavailable', async () => {
    vi.mocked(mockClient.request).mockResolvedValue(success({ diff_refs: null }));

    const result = await createMrDraftComment(mockClient, {
      projectId: 'p',
      mrIid: 1,
      body: 'Check',
      filePath: 'src/a.ts',
      line: 12,
      confirm: true,
    });

    expect(result.isError).toBe(true);
    expect(vi.mocked(mockClient.request)).toHaveBeenCalledTimes(1);
  });

  it('returns GitLab API errors without claiming a draft was created', async () => {
    vi.mocked(mockClient.request).mockResolvedValue(
      failure(createError('GITLAB_API_ERROR', 'Forbidden', { status: 403 })),
    );

    const result = await createMrDraftComment(mockClient, {
      projectId: 'p',
      mrIid: 1,
      body: 'Check',
      confirm: true,
    });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Forbidden');
  });
});
