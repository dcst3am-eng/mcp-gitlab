import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GitLabClient } from '../../gitlab/client.js';
import { getMrsByIssue } from '../get_mrs_by_issue.js';
import { success, failure, createError } from '../../utils/errors.js';

vi.mock('../../gitlab/client.js');

const mockMrs = [
  {
    id: 3,
    iid: 42,
    title: 'feat: implement PROJ-7 requirements',
    state: 'opened',
    author: { username: 'charlie' },
    assignees: [],
    labels: [],
  },
];

describe('get_mrs_by_issue', () => {
  let mockClient: GitLabClient;

  beforeEach(() => {
    mockClient = new GitLabClient() as unknown as GitLabClient;
    vi.clearAllMocks();
  });

  it('should return related MRs for a given issue IID', async () => {
    vi.mocked(mockClient.fetchAll).mockResolvedValue(success(mockMrs));

    const result = await getMrsByIssue(mockClient, { projectId: 'mygroup/myproject', issueIid: 7 });

    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.type).toBe('text');
    expect(result.content[0]!.text).toContain('PROJ-7');
    expect(vi.mocked(mockClient.fetchAll)).toHaveBeenCalledWith(
      'projects/mygroup%2Fmyproject/issues/7/related_merge_requests',
    );
  });

  it('should return empty array when no related MRs exist', async () => {
    vi.mocked(mockClient.fetchAll).mockResolvedValue(success([]));

    const result = await getMrsByIssue(mockClient, {
      projectId: 'mygroup/myproject',
      issueIid: 99,
    });

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text)).toEqual([]);
  });

  it('should return MCP error on 404 (project or issue not found)', async () => {
    vi.mocked(mockClient.fetchAll).mockResolvedValue(
      failure(createError('GITLAB_API_ERROR', 'GitLab API error: 404 Not Found', { status: 404 })),
    );

    const result = await getMrsByIssue(mockClient, { projectId: 'unknown/project', issueIid: 1 });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('404 Not Found');
  });

  it('should return MCP error on 403 (access denied)', async () => {
    vi.mocked(mockClient.fetchAll).mockResolvedValue(
      failure(createError('GITLAB_AUTH_ERROR', 'GitLab auth failed: Forbidden', { status: 403 })),
    );

    const result = await getMrsByIssue(mockClient, { projectId: 'private/project', issueIid: 5 });

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('Forbidden');
  });

  it('should URL-encode the projectId with slashes correctly', async () => {
    vi.mocked(mockClient.fetchAll).mockResolvedValue(success(mockMrs));

    await getMrsByIssue(mockClient, { projectId: 'group/subgroup/project', issueIid: 12 });

    const calledPath: string = vi.mocked(mockClient.fetchAll).mock.calls[0]![0] as string;
    expect(calledPath).toBe('projects/group%2Fsubgroup%2Fproject/issues/12/related_merge_requests');
  });
});
