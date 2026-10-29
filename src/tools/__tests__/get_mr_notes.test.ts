import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GitLabClient } from '../../gitlab/client.js';
import { getMrNotes } from '../get_mr_notes.js';
import { success, failure, createError } from '../../utils/errors.js';

vi.mock('../../gitlab/client.js');

describe('get_mr_notes', () => {
  let mockClient: GitLabClient;

  beforeEach(() => {
    mockClient = new GitLabClient() as unknown as GitLabClient;
    vi.clearAllMocks();
  });

  it('should return notes and filter system notes by default', async () => {
    const mockNotes = [
      { id: 1, body: 'real comment', system: false },
      { id: 2, body: 'label changed', system: true },
    ];
    vi.mocked(mockClient.fetchAll).mockResolvedValue(success(mockNotes));

    const result = await getMrNotes(mockClient, { projectId: 'p', mrIid: 1, includeSystem: false });

    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0]!.text);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].body).toBe('real comment');
    expect(vi.mocked(mockClient.fetchAll)).toHaveBeenCalledWith(
      'projects/p/merge_requests/1/notes',
    );
  });

  it('should include system notes when requested', async () => {
    const mockNotes = [
      { id: 1, body: 'real comment', system: false },
      { id: 2, body: 'label changed', system: true },
    ];
    vi.mocked(mockClient.fetchAll).mockResolvedValue(success(mockNotes));

    const result = await getMrNotes(mockClient, {
      projectId: 'p',
      mrIid: 1,
      includeSystem: true,
    });

    const parsed = JSON.parse(result.content[0]!.text);
    expect(parsed).toHaveLength(2);
  });

  it('should handle API errors', async () => {
    vi.mocked(mockClient.fetchAll).mockResolvedValue(
      failure(createError('API_ERROR', 'Not Found')),
    );

    const result = await getMrNotes(mockClient, { projectId: 'p', mrIid: 1, includeSystem: false });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Error: Not Found');
  });
});
