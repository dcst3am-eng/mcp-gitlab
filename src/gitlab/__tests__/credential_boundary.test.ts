import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import { type AddressInfo } from 'node:net';
import { GitLabClient } from '../client.js';
import { log } from '../../utils/logger.js';
import { getMrDiff } from '../../tools/get_mr_diff.js';
vi.mock('node:fs');
const token = 'synthetic-credential-canary';
const safe = {
  baseUrl: 'https://gitlab.example/api/v4',
  allowedOrigin: 'https://gitlab.example',
  token,
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('GITLAB_BASE_URL', '');
  vi.stubEnv('GITLAB_ALLOWED_ORIGIN', '');
  vi.stubEnv('GITLAB_ALLOW_INSECURE_HTTP', '');
  vi.mocked(fs.existsSync).mockReturnValue(true);
  vi.mocked(fs.readFileSync).mockReturnValue(token);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('credential destination boundary', () => {
  it.each([
    {},
    { baseUrl: safe.baseUrl },
    { allowedOrigin: safe.allowedOrigin },
    { ...safe, baseUrl: ' https://gitlab.example/api/v4' },
    { ...safe, baseUrl: 'https://gitlab.example/api/v4\n' },
    { ...safe, allowedOrigin: 'https://gitlab.example/somepath' },
    { ...safe, allowedOrigin: 'https://gitlab.example?token=secret' },
    { ...safe, baseUrl: 'https://gitlab.example./api/v4' },
    { ...safe, baseUrl: 'http://gitlab.example/api/v4', allowedOrigin: 'http://gitlab.example' },
    { ...safe, baseUrl: 'https://gitlab.com/api/v4' },
    { ...safe, baseUrl: 'http://gitlab.example/api/v4' },
    { ...safe, baseUrl: 'https://gitlab.example:8443/api/v4' },
    { ...safe, baseUrl: 'https://gitlab.example.attacker.invalid/api/v4' },
    { ...safe, baseUrl: 'https://user:password@gitlab.example/api/v4' },
    { ...safe, baseUrl: 'https://gitlab.example/api/v4?token=secret' },
    { ...safe, baseUrl: 'https://gitlab.example/api/v4#fragment' },
    { ...safe, baseUrl: 'file:///api/v4' },
  ])('rejects invalid/missing configuration before reading credentials: %#', (config) => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    expect(() => new GitLabClient(config)).toThrow();
    expect(fs.readFileSync).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([
    'https://evil.invalid/api/v4/user',
    '//evil.invalid/api/v4/user',
    'https://gitlab.example:8443/api/v4/user',
    'http://gitlab.example/api/v4/user',
    'https://gitlab.example.evil.invalid/api/v4/user',
    '/../user',
    '../../user',
    'https://gitlab.example/elsewhere',
    'https://gitlab.example/api/v40/user',
    'https://gitlab.example/api/v4/%2e%2e/user',
    ' https://evil.invalid/api/v4/user',
    '\\\\evil.invalid/api/v4/user',
  ])('denies unsafe URL through all request methods: %s', async (path) => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const client = new GitLabClient({ ...safe, token: undefined });
    const results = await Promise.all([
      client.request(path, {}, 0),
      client.fetchAll(path),
      client.fetchPage(path, 1, 20),
    ]);
    expect(results.every((r) => !r.ok)).toBe(true);
    expect(fs.readFileSync).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('permits only exact configured origin and API prefix for real requests and pages', async () => {
    const received: Array<{
      url: string;
      token: string | null;
      redirect: RequestRedirect | undefined;
    }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: URL | string, init: RequestInit) => {
        received.push({
          url: String(input),
          token: new Headers(init.headers).get('Private-Token'),
          redirect: init.redirect,
        });
        return new Response('[]', { headers: { 'X-Next-Page': '', 'X-Total-Pages': '1' } });
      }),
    );
    const client = new GitLabClient({ ...safe, baseUrl: 'https://gitlab.EXAMPLE:443/api/v4' });
    expect((await client.request('user', { redirect: 'follow' }, 0)).ok).toBe(true);
    expect((await client.fetchAll('projects')).ok).toBe(true);
    expect((await client.fetchPage('projects', 1, 10)).ok).toBe(true);
    expect(received.map((v) => new URL(v.url).origin)).toEqual([
      'https://gitlab.example',
      'https://gitlab.example',
      'https://gitlab.example',
    ]);
    expect(received.every((v) => v.token === token && v.redirect === 'error')).toBe(true);
  });
  it('does not expose echoed credentials through logs or returned errors', async () => {
    const logs: string[] = [];
    for (const level of ['info', 'debug', 'warn', 'error'] as const)
      vi.spyOn(log, level).mockImplementation((...args) => {
        logs.push(JSON.stringify(args));
      });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(token, { status: 500, statusText: token })),
    );
    const result = await new GitLabClient(safe).request('user', {}, 0);
    expect(result.ok).toBe(false);
    expect(JSON.stringify({ logs, result })).not.toContain(token);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error(token);
      }),
    );
    const errors = await Promise.all([
      new GitLabClient(safe).request('user', {}, 0),
      new GitLabClient(safe).fetchAll('projects'),
      new GitLabClient(safe).fetchPage('projects', 1, 20),
    ]);
    expect(JSON.stringify({ logs, errors })).not.toContain(token);
  });
});

describe('real local redirect boundary with synthetic credentials only', () => {
  it('never follows redirects to another origin even when caller requests follow', async () => {
    let destinationHits = 0;
    let sourceHits = 0;
    const destination = http.createServer((_req, res) => {
      destinationHits++;
      res.end('{}');
    });
    await new Promise<void>((resolve) => destination.listen(0, '127.0.0.1', resolve));
    const destinationOrigin = `http://127.0.0.1:${(destination.address() as AddressInfo).port}`;
    const source = http.createServer((_req, res) => {
      sourceHits++;
      res.writeHead(302, { Location: destinationOrigin + '/api/v4/user' });
      res.end();
    });
    await new Promise<void>((resolve) => source.listen(0, '127.0.0.1', resolve));
    const sourceOrigin = `http://127.0.0.1:${(source.address() as AddressInfo).port}`;
    try {
      const client = new GitLabClient({
        baseUrl: sourceOrigin + '/api/v4',
        allowedOrigin: sourceOrigin,
        allowInsecureHttp: true,
        token,
      });
      const results = await Promise.all([
        client.request('redirect', { redirect: 'follow' }, 0),
        client.fetchAll('redirect'),
        client.fetchPage('redirect', 1, 10),
      ]);
      expect(results.every((r) => !r.ok)).toBe(true);
      expect(sourceHits).toBe(3);
      expect(destinationHits).toBe(0);
    } finally {
      source.closeAllConnections();
      destination.closeAllConnections();
      await Promise.all([
        new Promise<void>((resolve) => source.close(() => resolve())),
        new Promise<void>((resolve) => destination.close(() => resolve())),
      ]);
    }
  });
});

describe('successful raw response credential echo', () => {
  it('keeps structured diff fallback without logging the raw HTTP200 body', async () => {
    const logs: string[] = [];
    for (const level of ['info', 'debug', 'warn', 'error'] as const)
      vi.spyOn(log, level).mockImplementation((...args) => {
        logs.push(JSON.stringify(args));
      });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: URL | string) =>
        String(input).endsWith('.diff')
          ? new Response(token)
          : new Response(
              JSON.stringify([
                {
                  old_path: 'fixture.py',
                  new_path: 'fixture.py',
                  diff: '@@ -1 +1 @@\n-wrong\n+fixed',
                },
              ]),
              { headers: { 'X-Next-Page': '' } },
            ),
      ),
    );
    const result = await getMrDiff(new GitLabClient(safe), { projectId: '388', mrIid: 7 });
    expect(result.content[0]!.text).toContain('--- fixture.py');
    expect(result.content[0]!.text).toContain('+fixed');
    expect(JSON.stringify({ logs, result })).not.toContain(token);
  });
});
