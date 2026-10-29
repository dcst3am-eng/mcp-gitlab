import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GitLabClient } from '../../gitlab/client.js';
import { getMrDiff } from '../get_mr_diff.js';
import { success, failure, createError } from '../../utils/errors.js';

vi.mock('../../gitlab/client.js');

describe('get_mr_diff', () => {
  let mockClient: GitLabClient;

  beforeEach(() => {
    mockClient = new GitLabClient() as unknown as GitLabClient;
    vi.clearAllMocks();
  });

  it('should return raw diff if successful and valid', async () => {
    const mockDiff = 'diff --git a/file b/file\n--- a/file\n+++ b/file\n@@ -1 +1 @@\n-old\n+new';
    vi.mocked(mockClient.request).mockResolvedValueOnce(success(mockDiff));

    const result = await getMrDiff(mockClient, { projectId: 'test/project', mrIid: 101 });

    expect(result.content[0]!.text).toBe(mockDiff);
    expect(vi.mocked(mockClient.request)).toHaveBeenCalledWith(
      expect.stringContaining('.diff'),
      expect.any(Object),
      1,
      true,
      true,
    );
  });

  it('should fallback to /diffs API if raw diff is not a diff', async () => {
    vi.mocked(mockClient.request).mockResolvedValueOnce(success('<html>Not a diff</html>'));
    const mockApiDiffs = [
      { old_path: 'file.js', new_path: 'file.js', diff: '@@ -1 +1 @@\n-old\n+new' },
    ];
    vi.mocked(mockClient.fetchAll).mockResolvedValueOnce(success(mockApiDiffs));

    const result = await getMrDiff(mockClient, { projectId: 'test/project', mrIid: 101 });

    expect(result.content[0]!.text).toContain('--- file.js');
    expect(vi.mocked(mockClient.fetchAll)).toHaveBeenCalledWith(
      expect.stringContaining('/diffs'),
      expect.any(Object),
      true,
    );
  });

  it('should fallback to /changes API if /diffs fails', async () => {
    vi.mocked(mockClient.request).mockResolvedValueOnce(
      failure(createError('ERROR', 'Raw failed')),
    );
    vi.mocked(mockClient.fetchAll).mockResolvedValueOnce(
      failure(createError('ERROR', 'Diffs failed')),
    );

    const mockChanges = {
      changes: [{ old_path: 'file.js', new_path: 'file.js', diff: '@@ -1 +1 @@\n-old\n+new' }],
    };
    vi.mocked(mockClient.request).mockResolvedValueOnce(success(mockChanges));

    const result = await getMrDiff(mockClient, { projectId: 'test/project', mrIid: 101 });

    expect(result.content[0]!.text).toContain('--- file.js');
    expect(result.content[0]!.text).toContain('@@ -1 +1 @@');
  });
});
