import { describe, expect, it, vi } from 'vitest';
import { type GitLabClient } from '../../gitlab/client.js';
import { success, failure, createError } from '../../utils/errors.js';
import { listProjectPipelines } from '../list_project_pipelines.js';
import { listPipelineJobs } from '../list_pipeline_jobs.js';

function client(): GitLabClient {
  return { fetchAll: vi.fn() } as unknown as GitLabClient;
}

describe('pipeline reads', () => {
  const mergeSha = 'abcd0123abcd0123abcd0123abcd0123abcd0123';
  const input = { projectId: '23', ref: 'release/example', sha: mergeSha };
  const deployed = {
    id: 901,
    project_id: 23,
    ref: 'release/example',
    sha: mergeSha,
    status: 'success',
    source: 'push',
    web_url: 'https://gitlab.example/app/-/pipelines/901',
  };

  it('finds a push pipeline for exactly the requested target branch and merge commit', async () => {
    const c = client();
    vi.mocked(c.fetchAll).mockResolvedValue(success([deployed]));

    const result = await listProjectPipelines(c, { ...input, projectId: 'team/app' });

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text)).toEqual([deployed]);
    expect(vi.mocked(c.fetchAll)).toHaveBeenCalledWith(
      'projects/team%2Fapp/pipelines?ref=release%2Fexample&sha=abcd0123abcd0123abcd0123abcd0123abcd0123&source=push',
    );
  });

  it('reports an empty result while the exact pipeline has not appeared', async () => {
    const c = client();
    vi.mocked(c.fetchAll).mockResolvedValue(success([]));

    expect(await listProjectPipelines(c, input)).toEqual({ content: [{ type: 'text', text: '[]' }] });
  });

  it.each([
    { ...deployed, project_id: 24 },
    { ...deployed, ref: 'feature/example' },
    { ...deployed, sha: 'a'.repeat(40) },
    { ...deployed, source: 'web' },
    { ...deployed, id: null },
    { ...deployed, status: null },
  ])('fails closed when the provider returns malformed or unrelated pipeline metadata %#', async (row) => {
    const c = client();
    vi.mocked(c.fetchAll).mockResolvedValue(success([deployed, row]));

    expect((await listProjectPipelines(c, input)).isError).toBe(true);
  });

  it('distinguishes upstream errors and invalid abbreviated SHA from an empty pipeline list', async () => {
    const c = client();
    vi.mocked(c.fetchAll).mockResolvedValue(failure(createError('GITLAB_AUTH_ERROR', 'Forbidden')));

    expect((await listProjectPipelines(c, { ...input, sha: mergeSha.slice(0, 8) })).isError).toBe(
      true,
    );
    expect(c.fetchAll).not.toHaveBeenCalled();
    expect((await listProjectPipelines(c, input)).isError).toBe(true);
  });

  it('lists all jobs for the verified pipeline so the current deploy can be selected', async () => {
    const c = client();
    vi.mocked(c.fetchAll).mockResolvedValue(success([{ id: 8 }]));

    const result = await listPipelineJobs(c, { projectId: 'team/app', pipelineId: 901 });

    expect(JSON.parse(result.content[0]!.text)).toEqual([{ id: 8 }]);
    expect(c.fetchAll).toHaveBeenCalledWith(
      'projects/team%2Fapp/pipelines/901/jobs?include_retried=true',
    );
  });
});
