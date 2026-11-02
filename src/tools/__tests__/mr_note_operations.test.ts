import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitLabClient } from '../../gitlab/client.js';
import { createMrInternalNote, getMrNote, getMrNotesPage } from '../mr_note_operations.js';

const client = () =>
  new GitLabClient({
    token: 'fixture',
    baseUrl: 'https://gitlab.example/api/v4',
    allowedOrigin: 'https://gitlab.example',
  });

describe('bounded MR note operations', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads complete pages and one exact note without truncation', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const value = new URL(url);
        if (value.pathname.endsWith('/notes/7'))
          return new Response(JSON.stringify({ id: 7, body: 'full body' }));
        return new Response(JSON.stringify([{ id: 7, body: 'full body' }]), {
          headers: {
            'X-Page': value.searchParams.get('page') || '',
            'X-Next-Page': value.searchParams.get('page') === '1' ? '2' : '',
          },
        });
      }),
    );
    const page = await getMrNotesPage(client(), {
      projectId: '388',
      mrIid: 9,
      page: 1,
      perPage: 1,
    });
    expect(JSON.parse(page.content[0]!.text).next_page).toBe(2);
    const end = await getMrNotesPage(client(), { projectId: '388', mrIid: 9, page: 2, perPage: 1 });
    expect(JSON.parse(end.content[0]!.text).complete).toBe(true);
    const exact = await getMrNote(client(), { projectId: '388', mrIid: 9, noteId: 7 });
    expect(JSON.parse(exact.content[0]!.text).body).toBe('full body');
  });

  it('fails closed on missing pagination evidence and inaccessible later page', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('[]')),
    );
    expect(
      (await getMrNotesPage(client(), { projectId: '388', mrIid: 9, page: 1, perPage: 20 }))
        .isError,
    ).toBe(true);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('forbidden', { status: 403 })),
    );
    expect(
      (await getMrNotesPage(client(), { projectId: '388', mrIid: 9, page: 2, perPage: 20 }))
        .isError,
    ).toBe(true);
  });

  it('posts only an explicit internal note and checks the returned flag', async () => {
    const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
      expect(JSON.parse(String(init.body))).toEqual({ body: 'safe', internal: true });
      return new Response(JSON.stringify({ id: 42, body: 'safe', internal: true }));
    });
    vi.stubGlobal('fetch', fetcher);
    const result = await createMrInternalNote(client(), {
      projectId: '388',
      mrIid: 9,
      body: 'safe',
      internal: true,
      confirm: true,
    });
    expect(JSON.parse(result.content[0]!.text).id).toBe(42);
    expect(fetcher).toHaveBeenCalledTimes(1);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ id: 42, body: 'safe', internal: false }))),
    );
    expect(
      (
        await createMrInternalNote(client(), {
          projectId: '388',
          mrIid: 9,
          body: 'safe',
          internal: true,
          confirm: true,
        })
      ).isError,
    ).toBe(true);
  });

  it('does not retry POST after an unknown server outcome', async () => {
    const fetcher = vi.fn(async () => new Response('error', { status: 503 }));
    vi.stubGlobal('fetch', fetcher);
    expect(
      (
        await createMrInternalNote(client(), {
          projectId: '388',
          mrIid: 9,
          body: 'safe',
          internal: true,
          confirm: true,
        })
      ).isError,
    ).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
