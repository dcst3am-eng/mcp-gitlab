import { describe, expect, it, vi } from 'vitest';
import { GitLabClient } from '../../gitlab/client.js';
import { createError, failure, success } from '../../utils/errors.js';
import { getMrReviewContext } from '../get_mr_review_context.js';
import { getMrReviewContextPage } from '../get_mr_review_context_page.js';

vi.mock('../../gitlab/client.js');
const sha = (char: string) => char.repeat(40);
const version = {
  id: 10,
  base_commit_sha: sha('a'),
  start_commit_sha: sha('b'),
  head_commit_sha: sha('c'),
  state: 'collected',
  created_at: '2026-10-28T09:00:00Z',
};
const note = (id: number, body = `note ${id}`) => ({
  id,
  body,
  author: { id: 3, name: 'Developer', username: 'dev' },
  created_at: '2026-10-28T09:00:00Z',
  updated_at: '2026-10-28T09:00:00Z',
  resolvable: true,
  resolved: false,
});
const discussion = (id: number, notes = [note(id)]) => ({
  id: `thread-${id}`,
  individual_note: false,
  notes,
});

type Fixtures = {
  discussions?: ReturnType<typeof discussion>[];
  files?: Array<{
    old_path: string;
    new_path: string;
    collapsed: boolean;
    too_large: boolean;
    diff: string;
  }>;
  overflow?: boolean;
  failDiscussions?: boolean;
  changedHead?: boolean;
  headChangeAfter?: number;
  missingVersion?: boolean;
};
function fixtureClient(f: Fixtures = {}) {
  const client = new GitLabClient() as unknown as GitLabClient;
  let mrReads = 0;
  vi.mocked(client.request).mockImplementation(async (path) => {
    if (path.endsWith('/merge_requests/7')) {
      mrReads++;
      return success({
        project_id: 1,
        iid: 7,
        source_branch: 'feature',
        target_branch: 'main',
        sha:
          (f.changedHead && mrReads >= 3) ||
          (f.headChangeAfter !== undefined && mrReads >= f.headChangeAfter)
            ? sha('d')
            : sha('c'),
      });
    }
    if (path.endsWith('/versions/10'))
      return success({
        ...version,
        real_size: String(f.files?.length ?? 0),
        diffs: f.files ?? [],
      });
    if (path.includes('/repository/branches/')) return success({ commit: { id: sha('b') } });
    if (path.endsWith('/changes')) return success({ overflow: f.overflow ?? false });
    throw new Error(`unexpected path ${path}`);
  });
  vi.mocked(client.fetchAll).mockImplementation(async (path) => {
    if (path.endsWith('/versions')) return success(f.missingVersion ? [] : [version]);
    if (path.endsWith('/commits')) return success([{ id: sha('c'), parent_ids: [sha('a')] }]);
    if (path.endsWith('/discussions'))
      return f.failDiscussions
        ? failure(createError('GITLAB_API_ERROR', 'discussion page failed'))
        : success(f.discussions ?? []);
    throw new Error(`unexpected path ${path}`);
  });
  return client;
}
const input = {
  projectId: '1',
  mrIid: 7,
  section: 'discussions' as const,
  maxChars: 50_000,
};
function page(result: { content: Array<{ text: string }>; isError?: boolean }) {
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0]!.text) as {
    snapshot_status: string;
    source_complete: boolean;
    section_complete: boolean;
    source_reasons: string[];
    fragment: string;
    fragment_total_chars: number;
    next_cursor: string | null;
    reason?: string;
  };
}

async function collect(client: GitLabClient, maxChars: number) {
  let cursor: string | null = null;
  let output = '';
  let count = 0;
  do {
    const result = page(
      await getMrReviewContextPage(client, {
        ...input,
        maxChars,
        ...(cursor ? { cursor } : {}),
      }),
    );
    expect(result.snapshot_status).toBe('consistent');
    expect(result.source_complete).toBe(true);
    output += result.fragment;
    cursor = result.next_cursor;
    count++;
    expect(count).toBeLessThan(1_000);
    if (cursor) expect(result.section_complete).toBe(false);
    else expect(result.section_complete).toBe(true);
  } while (cursor);
  return {
    value: JSON.parse(output) as ReturnType<typeof discussion>[],
    count,
    length: output.length,
  };
}

describe('get_mr_review_context_page', () => {
  it('summarizes a small MR and retains the legacy v1 contract', async () => {
    const client = fixtureClient({ discussions: [discussion(1)] });
    const summary = page(
      await getMrReviewContextPage(client, {
        projectId: '1',
        mrIid: 7,
        section: 'summary',
        maxChars: 50_000,
      }),
    );
    expect(summary.section_complete).toBe(true);
    expect(JSON.parse(summary.fragment).counts.discussions).toBe(1);
    const old = await getMrReviewContext(client, { projectId: '1', mrIid: 7 });
    expect(old.isError).toBeUndefined();
    expect(JSON.parse(old.content[0]!.text).schema_version).toBe(1);
    expect(JSON.parse(old.content[0]!.text).discussions[0].notes[0].id).toBe(1);
  });

  it('reassembles a response above 200k without truncating a note', async () => {
    const client = fixtureClient({
      discussions: [discussion(1, [note(1, 'x'.repeat(210_000))])],
    });
    const { value, count, length } = await collect(client, 50_000);
    expect(length).toBeGreaterThan(200_000);
    expect(count).toBeGreaterThan(4);
    expect(value[0]!.notes[0]!.body.length).toBe(210_000);
    const old = await getMrReviewContext(client, { projectId: '1', mrIid: 7 });
    expect(old.isError).toBe(true);
  });

  it('preserves hundreds of discussions and every reply across fragments', async () => {
    const all = Array.from({ length: 250 }, (_, i) =>
      discussion(i + 1, [note(i * 3 + 1), note(i * 3 + 2), note(i * 3 + 3)]),
    );
    const { value, count } = await collect(fixtureClient({ discussions: all }), 4_000);
    expect(count).toBeGreaterThan(1);
    expect(value).toHaveLength(250);
    expect(value.flatMap((d) => d.notes.map((n) => n.id))).toHaveLength(750);
    expect(value[249]!.notes[2]!.id).toBe(750);
  });

  it('preserves a discussion whose replies span multiple MCP fragments', async () => {
    const replies = Array.from({ length: 120 }, (_, i) => note(i + 1, 'reply'.repeat(30)));
    const { value, count } = await collect(
      fixtureClient({ discussions: [discussion(1, replies)] }),
      2_000,
    );
    expect(count).toBeGreaterThan(10);
    expect(value[0]!.notes.map((n) => n.id)).toEqual(Array.from({ length: 120 }, (_, i) => i + 1));
  });

  it('returns one addressed discussion and one addressed diff file', async () => {
    const client = fixtureClient({
      discussions: [discussion(1), discussion(2)],
      files: [
        {
          old_path: 'a.vue',
          new_path: 'a.vue',
          collapsed: false,
          too_large: false,
          diff: '@@',
        },
        {
          old_path: 'b.vue',
          new_path: 'b.vue',
          collapsed: false,
          too_large: false,
          diff: '@@',
        },
      ],
    });
    const thread = page(
      await getMrReviewContextPage(client, {
        ...input,
        discussionId: 'thread-2',
      }),
    );
    expect(JSON.parse(thread.fragment).id).toBe('thread-2');
    const file = page(
      await getMrReviewContextPage(client, {
        projectId: '1',
        mrIid: 7,
        section: 'diff',
        filePath: 'b.vue',
        maxChars: 50_000,
      }),
    );
    expect(
      JSON.parse(file.fragment).files.map((item: { new_path: string }) => item.new_path),
    ).toEqual(['b.vue']);
    expect(file.source_complete).toBe(true);
  });

  it('continues a selected discussion with replies across fragments', async () => {
    const client = fixtureClient({
      discussions: [discussion(1), discussion(2, [note(2, 'x'.repeat(5_000)), note(3, 'reply')])],
    });
    let cursor: string | null = null;
    let serialized = '';
    let pages = 0;
    do {
      const result = page(
        await getMrReviewContextPage(client, {
          ...input,
          discussionId: 'thread-2',
          maxChars: 2_000,
          ...(cursor ? { cursor } : {}),
        }),
      );
      serialized += result.fragment;
      cursor = result.next_cursor;
      pages++;
      expect(pages).toBeLessThan(20);
    } while (cursor);
    const selected = JSON.parse(serialized) as ReturnType<typeof discussion>;
    expect(pages).toBeGreaterThan(1);
    expect(selected.id).toBe('thread-2');
    expect(selected.notes.map((item) => item.body)).toEqual(['x'.repeat(5_000), 'reply']);
  });

  it('does not expose partial data after an API page error', async () => {
    const result = await getMrReviewContextPage(fixtureClient({ failDiscussions: true }), input);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('discussion page failed');
  });

  it('reports an inconsistent snapshot when HEAD changes during loading', async () => {
    const result = page(await getMrReviewContextPage(fixtureClient({ changedHead: true }), input));
    expect(result.snapshot_status).toBe('inconsistent');
    expect(result.section_complete).toBe(false);
    expect(result.source_complete).toBe(false);
    expect(result.next_cursor).toBeNull();
  });

  it('rejects continuation after HEAD changes between requests', async () => {
    const client = fixtureClient({
      discussions: [discussion(1, [note(1, 'x'.repeat(5_000))])],
      headChangeAfter: 4,
    });
    const first = page(await getMrReviewContextPage(client, { ...input, maxChars: 2_000 }));
    expect(first.next_cursor).not.toBeNull();
    const next = page(
      await getMrReviewContextPage(client, {
        ...input,
        maxChars: 2_000,
        cursor: first.next_cursor!,
      }),
    );
    expect(next.snapshot_status).toBe('inconsistent');
    expect(next.reason).toBe('head_changed');
    expect(next.next_cursor).toBeNull();
  });

  it('marks GitLab overflow and omitted file diffs as source incomplete', async () => {
    const client = fixtureClient({
      overflow: true,
      files: [
        {
          old_path: 'big.vue',
          new_path: 'big.vue',
          collapsed: true,
          too_large: true,
          diff: '',
        },
      ],
    });
    const result = page(
      await getMrReviewContextPage(client, {
        projectId: '1',
        mrIid: 7,
        section: 'diff',
        maxChars: 50_000,
      }),
    );
    expect(result.section_complete).toBe(true);
    expect(result.source_complete).toBe(false);
    expect(result.source_reasons).toEqual(['overflow', 'collapsed', 'too_large']);
  });

  it('errors on an unavailable diff version', async () => {
    const result = await getMrReviewContextPage(fixtureClient({ missingVersion: true }), input);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain('unavailable');
  });

  it('replays the same page exactly and detects changed discussion content', async () => {
    const client = fixtureClient({
      discussions: [discussion(1, [note(1, 'x'.repeat(5_000))])],
    });
    const first = page(await getMrReviewContextPage(client, { ...input, maxChars: 2_000 }));
    const second = page(await getMrReviewContextPage(client, { ...input, maxChars: 2_000 }));
    expect(second.fragment).toBe(first.fragment);
    expect(second.next_cursor).toBe(first.next_cursor);
    expect(first.next_cursor).not.toBeNull();
    const nextA = page(
      await getMrReviewContextPage(client, {
        ...input,
        maxChars: 2_000,
        cursor: first.next_cursor!,
      }),
    );
    const nextB = page(
      await getMrReviewContextPage(client, {
        ...input,
        maxChars: 2_000,
        cursor: first.next_cursor!,
      }),
    );
    expect(nextB.fragment).toBe(nextA.fragment);
    expect(nextB.next_cursor).toBe(nextA.next_cursor);
    vi.mocked(client.fetchAll).mockImplementation(async (path) => {
      if (path.endsWith('/versions')) return success([version]);
      if (path.endsWith('/commits')) return success([{ id: sha('c'), parent_ids: [sha('a')] }]);
      return success([discussion(1, [note(1, 'changed')])]);
    });
    const changed = page(
      await getMrReviewContextPage(client, {
        ...input,
        maxChars: 2_000,
        cursor: first.next_cursor!,
      }),
    );
    expect(changed.snapshot_status).toBe('inconsistent');
    expect(changed.reason).toBe('section_changed');
    expect(changed.section_complete).toBe(false);
  });
});
