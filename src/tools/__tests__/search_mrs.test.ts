import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GitLabClient } from '../../gitlab/client.js';
import { searchMrs } from '../search_mrs.js';
import { success, failure, createError } from '../../utils/errors.js';

vi.mock('../../gitlab/client.js');

const mockMrs = [
  {
    id: 1,
    iid: 10,
    title: 'feat: PROJ-123 add login page',
    state: 'opened',
    author: { username: 'alice' },
    assignees: [],
    labels: ['feature'],
  },
  {
    id: 2,
    iid: 11,
    title: 'fix: PROJ-123 fix typo',
    state: 'merged',
    author: { username: 'bob' },
    assignees: [],
    labels: [],
  },
];

describe('search_mrs', () => {
  let mockClient: GitLabClient;

  beforeEach(() => {
    mockClient = new GitLabClient() as unknown as GitLabClient;
    vi.clearAllMocks();
  });

  it('should return matching MRs on success', async () => {
    vi.mocked(mockClient.fetchAll).mockResolvedValue(success(mockMrs));

    const result = await searchMrs(mockClient, { projectId: 'mygroup/myproject', state: 'all' });

    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.type).toBe('text');
    expect(result.content[0]!.text).toContain('PROJ-123');
  });

  it('should return empty array when no MRs match the search', async () => {
    vi.mocked(mockClient.fetchAll).mockResolvedValue(success([]));

    const result = await searchMrs(mockClient, {
      projectId: 'mygroup/myproject',
      search: 'NONEXISTENT-999',
      state: 'all',
    });

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text)).toEqual([]);
  });

  it('should return MCP error on 404 (project not found)', async () => {
    vi.mocked(mockClient.fetchAll).mockResolvedValue(
      failure(createError('GITLAB_API_ERROR', 'GitLab API error: 404 Not Found', { status: 404 })),
    );

    const result = await searchMrs(mockClient, { projectId: 'unknown/project', state: 'all' });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('404 Not Found');
  });

  it('should return MCP error on 403 (access denied)', async () => {
    vi.mocked(mockClient.fetchAll).mockResolvedValue(
      failure(createError('GITLAB_AUTH_ERROR', 'GitLab auth failed: Forbidden', { status: 403 })),
    );

    const result = await searchMrs(mockClient, { projectId: 'private/project', state: 'all' });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Forbidden');
  });

  it('should build correct URL when multiple filters are combined', async () => {
    vi.mocked(mockClient.fetchAll).mockResolvedValue(success(mockMrs));

    await searchMrs(mockClient, {
      projectId: 'mygroup/myproject',
      search: 'PROJ-123',
      state: 'opened',
      authorUsername: 'alice',
      assigneeUsername: 'bob',
      labels: 'feature,backend',
      sourceBranch: 'feat/PROJ-123',
    });

    const calledPath: string = vi.mocked(mockClient.fetchAll).mock.calls[0]![0] as string;
    expect(calledPath).toContain('projects/mygroup%2Fmyproject/merge_requests');
    expect(calledPath).toContain('search=PROJ-123');
    expect(calledPath).toContain('state=opened');
    expect(calledPath).toContain('author_username=alice');
    expect(calledPath).toContain('assignee_username=bob');
    expect(calledPath).toContain('labels=feature%2Cbackend');
    expect(calledPath).toContain('source_branch=feat%2FPROJ-123');
  });
});
