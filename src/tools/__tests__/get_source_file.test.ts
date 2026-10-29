import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GitLabClient } from '../../gitlab/client.js';
import { getSourceFile } from '../get_source_file.js';
import { success, failure, createError } from '../../utils/errors.js';

vi.mock('../../gitlab/client.js');

describe('get_source_file', () => {
  let mockClient: GitLabClient;

  beforeEach(() => {
    mockClient = new GitLabClient() as unknown as GitLabClient;
    vi.clearAllMocks();
  });

  it('should return decoded file content on success', async () => {
    const mockFile = { content: Buffer.from('hello world').toString('base64'), size: 11 };
    vi.mocked(mockClient.request).mockResolvedValue(success(mockFile));

    const result = await getSourceFile(mockClient, {
      projectId: 'p',
      filePath: 'test.txt',
      ref: 'main',
    });

    expect(result.content[0]!.text).toBe('hello world');
  });

  it('should return error for large files', async () => {
    const mockFile = { content: '', size: 10 * 1024 * 1024 }; // 10MB
    vi.mocked(mockClient.request).mockResolvedValue(success(mockFile));

    const result = await getSourceFile(mockClient, {
      projectId: 'p',
      filePath: 'large.zip',
      ref: 'main',
    });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('File is too large');
  });

  it('should return specific error for 404', async () => {
    vi.mocked(mockClient.request).mockResolvedValue(
      failure(createError('GITLAB_API_ERROR', 'Not Found', { status: 404 })),
    );

    const result = await getSourceFile(mockClient, {
      projectId: 'p',
      filePath: 'none.txt',
      ref: 'main',
    });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('File not found');
  });
});
