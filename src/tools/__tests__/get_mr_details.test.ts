import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GitLabClient } from '../../gitlab/client.js';
import { getMrDetails } from '../get_mr_details.js';
import { success, failure, createError } from '../../utils/errors.js';

vi.mock('../../gitlab/client.js');

describe('get_mr_details', () => {
  let mockClient: GitLabClient;

  beforeEach(() => {
    mockClient = new GitLabClient() as unknown as GitLabClient;
    vi.clearAllMocks();
  });

  it('should return MR details on success', async () => {
    const mockMr = { iid: 101, title: 'Test MR', description: 'Desc' };
    vi.mocked(mockClient.request).mockResolvedValue(success(mockMr));

    const result = await getMrDetails(mockClient, { projectId: 'test/project', mrIid: 101 });

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text)).toEqual(mockMr);
    expect(vi.mocked(mockClient.request)).toHaveBeenCalledWith(
      'projects/test%2Fproject/merge_requests/101',
    );
  });

  it('should return error when MR not found', async () => {
    vi.mocked(mockClient.request).mockResolvedValue(
      failure(createError('NOT_FOUND', 'MR not found')),
    );

    const result = await getMrDetails(mockClient, { projectId: 'test/project', mrIid: 999 });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Error: MR not found');
  });
});
