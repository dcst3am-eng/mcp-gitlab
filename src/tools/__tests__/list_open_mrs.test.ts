import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GitLabClient } from '../../gitlab/client.js';
import { listOpenMrs } from '../list_open_mrs.js';
import { success, failure, createError } from '../../utils/errors.js';

vi.mock('../../gitlab/client.js');

describe('list_open_mrs', () => {
  let mockClient: GitLabClient;

  beforeEach(() => {
    mockClient = new GitLabClient() as unknown as GitLabClient;
    vi.clearAllMocks();
  });

  it('should return list of merge requests on success', async () => {
    const mockMrs = [{ id: 1, title: 'Test MR', iid: 101 }];
    vi.mocked(mockClient.fetchAll).mockResolvedValue(success(mockMrs));

    const result = await listOpenMrs(mockClient, { projectId: 'test/project', state: 'opened' });

    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toContain('Test MR');
    expect(vi.mocked(mockClient.fetchAll)).toHaveBeenCalledWith(
      'projects/test%2Fproject/merge_requests?state=opened',
    );
  });

  it('should return error when fetch fails', async () => {
    vi.mocked(mockClient.fetchAll).mockResolvedValue(
      failure(createError('API_ERROR', 'Failed to fetch')),
    );

    const result = await listOpenMrs(mockClient, { projectId: 'test/project', state: 'opened' });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Error: Failed to fetch');
  });
});
