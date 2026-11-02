import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GitLabClient } from '../client.js';
import fs from 'node:fs';

vi.mock('node:fs');

describe('GitLabClient', () => {
  const token = 'test-token';

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('GITLAB_BASE_URL', 'https://gitlab.example/api/v4');
    vi.stubEnv('GITLAB_ALLOWED_ORIGIN', 'https://gitlab.example');
    (fs.existsSync as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (fs.readFileSync as ReturnType<typeof vi.fn>).mockReturnValue(token);
    vi.stubGlobal('fetch', vi.fn());
    // Ensure env var is clean before each test
    delete process.env['GITLAB_TOKEN'];
  });

  afterEach(() => {
    delete process.env['GITLAB_TOKEN'];
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('should make a successful request', async () => {
    const mockData = { id: 1, title: 'Test MR' };
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(mockData),
      headers: new Headers(),
    });

    const client = new GitLabClient({ token });
    const result = await client.request('projects/1/merge_requests');

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toEqual(mockData);
    }
    expect(String(vi.mocked(global.fetch).mock.calls[0]![0])).toContain(
      'projects/1/merge_requests',
    );
    expect(global.fetch).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({
        headers: expect.any(Headers),
      }),
    );
  });

  it('should handle auth errors without retry', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status: 401,
      statusText: 'Unauthorized',
    });

    const client = new GitLabClient({ token });
    const result = await client.request('projects/1/merge_requests');

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('GITLAB_AUTH_ERROR');
    }
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('should retry on 500 errors', async () => {
    (global.fetch as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
      })
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ success: true }),
        headers: new Headers(),
      });

    const client = new GitLabClient({ token });
    const result = await client.request('test');

    expect(result.ok).toBe(true);
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it('does not retry a rate-limited write when retries are disabled', async () => {
    vi.useFakeTimers();
    try {
      (global.fetch as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({
          ok: false,
          status: 429,
          statusText: 'Too Many Requests',
          text: () => Promise.resolve('rate limited'),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ id: 99 }),
        });

      const client = new GitLabClient({ token });
      const resultPromise = client.request('test', { method: 'POST' }, 0);
      await vi.runAllTimersAsync();
      const result = await resultPromise;

      expect(result.ok).toBe(false);
      expect(global.fetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('should handle pagination with fetchAll', async () => {
    (global.fetch as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve([{ id: 1 }]),
        headers: new Headers({ 'X-Next-Page': '2' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve([{ id: 2 }]),
        headers: new Headers({ 'X-Next-Page': '' }),
      });

    const client = new GitLabClient({ token });
    const result = await client.fetchAll('test');

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toHaveLength(2);
      expect(result.value).toEqual([{ id: 1 }, { id: 2 }]);
    }
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it('fails instead of reporting complete pagination after a malformed page', async () => {
    (global.fetch as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve([{ id: 1 }]),
        headers: new Headers({ 'X-Next-Page': '2' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ message: 'unexpected object' }),
        headers: new Headers(),
      });

    const result = await new GitLabClient({ token }).fetchAll('test');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('GITLAB_API_ERROR');
  });

  it('should return GITLAB_NETWORK_ERROR when fetchAll encounters a network error', async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('network failure'));

    const client = new GitLabClient({ token });
    const result = await client.fetchAll('test');

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('GITLAB_NETWORK_ERROR');
      expect(result.error.message).toBe('GitLab network request failed');
    }
  });

  it('should return GITLAB_TIMEOUT_ERROR when request times out', async () => {
    const abortError = new Error('The operation was aborted');
    abortError.name = 'AbortError';
    (global.fetch as ReturnType<typeof vi.fn>).mockRejectedValueOnce(abortError);

    const client = new GitLabClient({ token });
    const result = await client.request('test', {}, 0); // retries=0 to skip backoff

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('GITLAB_TIMEOUT_ERROR');
    }
  });

  it('should read token from GITLAB_TOKEN env var when no file secrets are present', async () => {
    const envToken = 'env-gitlab-token';
    process.env['GITLAB_TOKEN'] = envToken;

    // No file secrets available
    (fs.existsSync as ReturnType<typeof vi.fn>).mockReturnValue(false);
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ id: 1 }),
      headers: new Headers(),
    });

    // GitLabClient without explicit token — should fall through to env var
    const client = new GitLabClient();
    const result = await client.request('projects/1/merge_requests');

    expect(result.ok).toBe(true);
    // Verify the env token was used as Private-Token header
    const calledHeaders = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0]![1]!
      .headers as Headers;
    expect(calledHeaders.get('Private-Token')).toBe(envToken);
  });

  it('should prefer file secret over GITLAB_TOKEN env var', async () => {
    const fileToken = 'file-gitlab-token';
    process.env['GITLAB_TOKEN'] = 'env-token-should-not-be-used';

    // File secret is available
    (fs.existsSync as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (fs.readFileSync as ReturnType<typeof vi.fn>).mockReturnValue(fileToken);
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ id: 1 }),
      headers: new Headers(),
    });

    const client = new GitLabClient();
    await client.request('projects/1/merge_requests');

    const calledHeaders = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0]![1]!
      .headers as Headers;
    expect(calledHeaders.get('Private-Token')).toBe(fileToken);
  });

  it('should throw when no token source is available', async () => {
    (fs.existsSync as ReturnType<typeof vi.fn>).mockReturnValue(false);
    // GITLAB_TOKEN not set (cleared in beforeEach)

    const client = new GitLabClient();

    await expect(client.request('projects/1/merge_requests')).rejects.toThrow(
      'GitLab token not found',
    );
  });
});
