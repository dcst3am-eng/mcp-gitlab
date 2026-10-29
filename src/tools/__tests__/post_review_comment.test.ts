import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GitLabClient } from '../../gitlab/client.js';
import { postReviewComment } from '../post_review_comment.js';
import { success, failure, createError } from '../../utils/errors.js';

vi.mock('../../gitlab/client.js');

describe('post_review_comment', () => {
  let mockClient: GitLabClient;

  beforeEach(() => {
    mockClient = new GitLabClient() as unknown as GitLabClient;
    vi.clearAllMocks();
  });

  it('should post comment when confirmed', async () => {
    vi.mocked(mockClient.request).mockResolvedValue(success({}));

    const result = await postReviewComment(mockClient, {
      projectId: 'p',
      mrIid: 1,
      body: 'nice review',
      confirm: true,
    });

    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toContain('successfully');
    expect(vi.mocked(mockClient.request)).toHaveBeenCalledWith(
      'projects/p/merge_requests/1/notes',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ body: 'nice review' }),
      }),
    );
  });

  it('should fail if not confirmed', async () => {
    const result = await postReviewComment(mockClient, {
      projectId: 'p',
      mrIid: 1,
      body: 'nice',
      confirm: false,
    });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Confirmation required');
    expect(vi.mocked(mockClient.request)).not.toHaveBeenCalled();
  });

  it('should return error on API failure', async () => {
    vi.mocked(mockClient.request).mockResolvedValue(
      failure(createError('API_ERROR', 'Forbidden', { status: 403 })),
    );

    const result = await postReviewComment(mockClient, {
      projectId: 'p',
      mrIid: 1,
      body: 'nice',
      confirm: true,
    });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Error: Forbidden');
  });
});
