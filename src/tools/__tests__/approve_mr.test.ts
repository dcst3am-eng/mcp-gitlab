import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GitLabClient } from '../../gitlab/client.js';
import { approveMr } from '../approve_mr.js';
import { success, failure, createError } from '../../utils/errors.js';

vi.mock('../../gitlab/client.js');

describe('approve_mr', () => {
  let mockClient: GitLabClient;

  beforeEach(() => {
    mockClient = new GitLabClient() as unknown as GitLabClient;
    vi.clearAllMocks();
  });

  it('should approve MR when confirmed', async () => {
    vi.mocked(mockClient.request).mockResolvedValue(success({}));

    const result = await approveMr(mockClient, {
      projectId: 'p',
      mrIid: 1,
      confirm: true,
    });

    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toContain('approved successfully');
    expect(vi.mocked(mockClient.request)).toHaveBeenCalledWith(
      'projects/p/merge_requests/1/approve',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('should fail if not confirmed', async () => {
    const result = await approveMr(mockClient, {
      projectId: 'p',
      mrIid: 1,
      confirm: false,
    });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Confirmation required');
    expect(vi.mocked(mockClient.request)).not.toHaveBeenCalled();
  });

  it('should handle API errors', async () => {
    vi.mocked(mockClient.request).mockResolvedValue(
      failure(createError('API_ERROR', 'Unauthorized', { status: 401 })),
    );

    const result = await approveMr(mockClient, {
      projectId: 'p',
      mrIid: 1,
      confirm: true,
    });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Error: Unauthorized');
  });
});
