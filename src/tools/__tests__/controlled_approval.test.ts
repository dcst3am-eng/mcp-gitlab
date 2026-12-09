import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitLabClient } from '../../gitlab/client.js';
import { success, failure, createError } from '../../utils/errors.js';
import { getMrApprovalContext, approveMrRevisionChecked } from '../controlled_approval.js';
vi.mock('../../gitlab/client.js');
const sha = (s: string) => s.repeat(40);
const expectedRevision = {
  base_sha: sha('a'),
  start_sha: sha('b'),
  head_sha: sha('c'),
  target_branch_head_sha: sha('d'),
  diff_version_id: 10,
};
const input = { projectId: '388', mrIid: 7, confirm: true, expectedRevision };
function fixture() {
  const client = new GitLabClient();
  const f = {
    approved: false,
    postApplied: true,
    postError: false,
    head: sha('c'),
    targetBranch: 'master',
    targetHead: sha('d'),
    versionReady: true,
    canApprove: true,
    reauth: false,
    allowAuthor: true,
    author: 83,
    enterprise: true,
    settingsMissing: false,
    member: 40,
    posts: [] as string[],
  };
  vi.mocked(client.fetchAll).mockResolvedValue(
    success([
      {
        id: 10,
        base_commit_sha: sha('a'),
        start_commit_sha: sha('b'),
        head_commit_sha: sha('c'),
        state: 'collected',
      },
    ]),
  );
  vi.mocked(client.request).mockImplementation(async (path, options) => {
    if (path === 'user') return success({ id: 83, state: 'active', locked: false });
    if (path === 'version') return success({ version: '18.11.12', enterprise: f.enterprise });
    if (path.endsWith('/members/all/83'))
      return success({ id: 83, state: 'active', access_level: f.member });
    if (path.endsWith(`/repository/branches/${f.targetBranch}`))
      return success({ commit: { id: f.targetHead } });
    if (path.endsWith('/merge_requests/7'))
      return success({
        project_id: 388,
        iid: 7,
        target_branch: f.targetBranch,
        sha: f.head,
        state: 'opened',
        draft: true,
        author: { id: f.author },
        detailed_merge_status: f.versionReady ? 'draft_status' : 'approvals_syncing',
        diff_refs: { head_sha: f.head },
        head_pipeline: null,
      });
    if (path.endsWith('/merge_request_approval_setting'))
      return f.settingsMissing
        ? failure(createError('GITLAB_API_ERROR', '404'))
        : success({
            allow_author_approval: { value: f.allowAuthor },
            allow_committer_approval: { value: true },
            require_reauthentication_to_approve: { value: f.reauth },
          });
    if (path.endsWith('/versions/10'))
      return success({
        id: 10,
        head_commit_sha: sha('c'),
        patch_id_sha: sha('a'),
      });
    if (path.endsWith('/approval_state')) return success({ rules: [] });
    if (path.endsWith('/approvals'))
      return success({
        user_can_approve: f.canApprove,
        user_has_approved: f.approved,
        approved_by: f.approved ? [{ user: { id: 83 } }] : [],
      });
    if (path.endsWith('/approve') && options?.method === 'POST') {
      f.posts.push(String(options.body));
      f.approved = f.postApplied;
      return f.postError
        ? failure(createError('GITLAB_NETWORK_ERROR', 'lost'))
        : success({ approved_by: [{ user: { id: 83 } }] });
    }
    throw new Error('Unexpected ' + path);
  });
  return { client, f };
}
afterEach(() => vi.unstubAllEnvs());
describe('controlled approval', () => {
  it('reads actual GitLab facts without claiming reviewer coverage', async () => {
    const { client } = fixture();
    const r = await getMrApprovalContext(client, input);
    expect(r.isError).toBeUndefined();
    expect(JSON.parse(r.content[0]!.text)).toMatchObject({
      actor_id: 83,
      head_sha: sha('c'),
      can_approve: true,
      approval_ready: true,
      constraints_verified: true,
      approved_by: [],
      draft: true,
      pipeline: null,
    });
    expect(r.content[0]!.text).not.toContain('review_coverage_complete');
  });
  it('POSTs sha with zero retry, verifies actual state and repeats without POST', async () => {
    vi.stubEnv('MCP_CAPABILITY_PROFILE', 'mr_approver');
    vi.stubEnv('GITLAB_APPROVAL_WRITE_ENABLED', 'true');
    const { client, f } = fixture();
    expect((await approveMrRevisionChecked(client, input)).isError).toBeUndefined();
    expect(f.approved).toBe(true);
    expect(f.posts.map((s) => JSON.parse(s))).toEqual([{ sha: sha('c') }]);
    const post = vi
      .mocked(client.request)
      .mock.calls.find(([p, o]) => p.endsWith('/approve') && o?.method === 'POST');
    expect(post?.[2]).toBe(0);
    const repeat = await approveMrRevisionChecked(client, input);
    expect(JSON.parse(repeat.content[0]!.text).already_applied).toBe(true);
    expect(f.posts).toHaveLength(1);
  });
  it('denies absent capability, confirmation and stale SHA', async () => {
    const { client, f } = fixture();
    expect((await approveMrRevisionChecked(client, input)).isError).toBe(true);
    vi.stubEnv('MCP_CAPABILITY_PROFILE', 'mr_approver');
    vi.stubEnv('GITLAB_APPROVAL_WRITE_ENABLED', 'true');
    expect((await approveMrRevisionChecked(client, { ...input, confirm: false })).isError).toBe(
      true,
    );
    f.head = sha('e');
    expect((await approveMrRevisionChecked(client, input)).isError).toBe(true);
    expect(f.posts).toEqual([]);
  });
  it.each(['sync', 'role', 'self', 'reauth', 'settings', 'canApprove'] as const)(
    'denies %s before POST',
    async (mode) => {
      vi.stubEnv('MCP_CAPABILITY_PROFILE', 'mr_approver');
      vi.stubEnv('GITLAB_APPROVAL_WRITE_ENABLED', 'true');
      const { client, f } = fixture();
      if (mode === 'sync') f.versionReady = false;
      if (mode === 'role') f.member = 10;
      if (mode === 'self') f.allowAuthor = false;
      if (mode === 'reauth') f.reauth = true;
      if (mode === 'settings') f.settingsMissing = true;
      if (mode === 'canApprove') f.canApprove = false;
      expect((await approveMrRevisionChecked(client, input)).isError).toBe(true);
      expect(f.posts).toEqual([]);
    },
  );
  it('never infers CE permission from missing approval settings', async () => {
    const { client, f } = fixture();
    f.enterprise = false;
    f.settingsMissing = true;
    const r = await getMrApprovalContext(client, input);
    expect(r.isError).toBeUndefined();
    expect(JSON.parse(r.content[0]!.text).constraints_verified).toBe(false);
  });
  it('recognizes committed approval after lost POST response', async () => {
    vi.stubEnv('MCP_CAPABILITY_PROFILE', 'mr_approver');
    vi.stubEnv('GITLAB_APPROVAL_WRITE_ENABLED', 'true');
    const { client, f } = fixture();
    f.postError = true;
    expect((await approveMrRevisionChecked(client, input)).isError).toBeUndefined();
    expect(f.approved).toBe(true);
  });
  it('does not claim success if POST did not apply', async () => {
    vi.stubEnv('MCP_CAPABILITY_PROFILE', 'mr_approver');
    vi.stubEnv('GITLAB_APPROVAL_WRITE_ENABLED', 'true');
    const { client, f } = fixture();
    f.postApplied = false;
    expect((await approveMrRevisionChecked(client, input)).isError).toBe(true);
    expect(f.approved).toBe(false);
  });
});

describe('approval races', () => {
  it('reads the fresh target tip when the expected branch name and reviewed diff stay stable', async () => {
    vi.stubEnv('MCP_CAPABILITY_PROFILE', 'interactive');
    const { client, f } = fixture();
    const normal = vi.mocked(client.request).getMockImplementation()!;
    vi.mocked(client.request).mockImplementation(async (...args) => {
      const result = await normal(...args);
      if (args[0].endsWith('/merge_request_approval_setting')) f.targetHead = sha('e');
      return result;
    });

    const result = await getMrApprovalContext(client, { ...input, expectedTargetBranch: 'master' });

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({
      head_sha: sha('c'),
      target_branch: 'master',
      target_branch_head_sha: sha('e'),
    });
  });

  it('approves the reviewed diff when only the explicitly bound target tip advances', async () => {
    vi.stubEnv('MCP_CAPABILITY_PROFILE', 'interactive');
    vi.stubEnv('GITLAB_APPROVAL_WRITE_ENABLED', 'true');
    const { client, f } = fixture();
    f.targetHead = sha('e');
    const normal = vi.mocked(client.request).getMockImplementation()!;
    vi.mocked(client.request).mockImplementation(async (...args) => {
      const result = await normal(...args);
      if (args[0].endsWith('/merge_request_approval_setting')) f.targetHead = sha('f');
      if (args[0].endsWith('/approve') && args[1]?.method === 'POST') f.targetHead = sha('0');
      return result;
    });

    const result = await approveMrRevisionChecked(client, {
      ...input,
      expectedTargetBranch: 'master',
    });

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      approved_by_user_id: 83,
      head_sha: sha('c'),
      verified: true,
    });
    expect(f.posts).toEqual([JSON.stringify({ sha: sha('c') })]);
  });

  it('keeps strict target tip matching without an expected target branch', async () => {
    vi.stubEnv('MCP_CAPABILITY_PROFILE', 'mr_approver');
    vi.stubEnv('GITLAB_APPROVAL_WRITE_ENABLED', 'true');
    const { client, f } = fixture();
    f.targetHead = sha('e');

    expect((await approveMrRevisionChecked(client, input)).isError).toBe(true);
    expect(f.posts).toEqual([]);
  });

  it('rejects target tip relaxation in the standalone approver profile before any GitLab call', async () => {
    vi.stubEnv('MCP_CAPABILITY_PROFILE', 'mr_approver');
    vi.stubEnv('GITLAB_APPROVAL_WRITE_ENABLED', 'true');
    const { client, f } = fixture();
    f.targetHead = sha('e');
    const branchBoundInput = { ...input, expectedTargetBranch: 'master' };

    expect((await getMrApprovalContext(client, branchBoundInput)).isError).toBe(true);
    expect((await approveMrRevisionChecked(client, branchBoundInput)).isError).toBe(true);
    expect(client.request).not.toHaveBeenCalled();
    expect(f.posts).toEqual([]);
  });

  it('rejects retargeting at the same HEAD and target tip during approval preflight', async () => {
    vi.stubEnv('MCP_CAPABILITY_PROFILE', 'interactive');
    vi.stubEnv('GITLAB_APPROVAL_WRITE_ENABLED', 'true');
    const { client, f } = fixture();
    const normal = vi.mocked(client.request).getMockImplementation()!;
    vi.mocked(client.request).mockImplementation(async (...args) => {
      const result = await normal(...args);
      if (args[0].endsWith('/merge_request_approval_setting')) f.targetBranch = 'release';
      return result;
    });

    const result = await approveMrRevisionChecked(client, {
      ...input,
      expectedTargetBranch: 'master',
    });

    expect(result.isError).toBe(true);
    expect(f.posts).toEqual([]);
  });

  it('rejects retargeting before approving at the same HEAD and target tip', async () => {
    vi.stubEnv('MCP_CAPABILITY_PROFILE', 'interactive');
    vi.stubEnv('GITLAB_APPROVAL_WRITE_ENABLED', 'true');
    const { client, f } = fixture();
    f.targetBranch = 'release';

    const result = await approveMrRevisionChecked(client, {
      ...input,
      expectedTargetBranch: 'master',
    });

    expect(result.isError).toBe(true);
    expect(f.posts).toEqual([]);
  });

  it.each([undefined, 'master'])(
    'does not verify a retargeted approval with branch binding %s',
    async (expectedTargetBranch) => {
      vi.stubEnv('MCP_CAPABILITY_PROFILE', 'interactive');
      vi.stubEnv('GITLAB_APPROVAL_WRITE_ENABLED', 'true');
      const { client, f } = fixture();
      const normal = vi.mocked(client.request).getMockImplementation()!;
      vi.mocked(client.request).mockImplementation(async (...args) => {
        const result = await normal(...args);
        if (args[0].endsWith('/approve') && args[1]?.method === 'POST') f.targetBranch = 'release';
        return result;
      });

      const result = await approveMrRevisionChecked(client, {
        ...input,
        expectedTargetBranch,
      });

      expect(result.isError).toBe(true);
      expect(f.posts).toHaveLength(1);
    },
  );

  it('rejects a changed reviewed diff while allowing target tip drift', async () => {
    vi.stubEnv('MCP_CAPABILITY_PROFILE', 'interactive');
    vi.stubEnv('GITLAB_APPROVAL_WRITE_ENABLED', 'true');
    const { client, f } = fixture();
    f.targetHead = sha('e');

    const result = await approveMrRevisionChecked(client, {
      ...input,
      expectedTargetBranch: 'master',
      expectedRevision: { ...expectedRevision, start_sha: sha('f') },
    });

    expect(result.isError).toBe(true);
    expect(f.posts).toEqual([]);
  });

  it('denies changed HEAD while reading approval settings', async () => {
    vi.stubEnv('MCP_CAPABILITY_PROFILE', 'mr_approver');
    vi.stubEnv('GITLAB_APPROVAL_WRITE_ENABLED', 'true');
    const { client, f } = fixture();
    const normal = vi.mocked(client.request).getMockImplementation()!;
    vi.mocked(client.request).mockImplementation(async (...args) => {
      const result = await normal(...args);
      if (args[0].endsWith('/merge_request_approval_setting')) f.head = sha('e');
      return result;
    });
    expect((await approveMrRevisionChecked(client, input)).isError).toBe(true);
    expect(f.posts).toEqual([]);
  });
});

describe('verified GitLab CE18.11.12 constraints provider', () => {
  it('uses fresh CE identity and effective eligibility without inventing EE rules', async () => {
    const { client, f } = fixture();
    f.enterprise = false;
    f.settingsMissing = true;
    const normal = vi.mocked(client.request).getMockImplementation()!;
    vi.mocked(client.request).mockImplementation(async (...args) => {
      if (args[0] === 'version')
        return success({ version: '18.11.12', revision: '592c6ce238b', enterprise: false });
      if (
        args[0].endsWith('/approval_state') ||
        args[0].endsWith('/merge_request_approval_setting')
      )
        throw new Error('verified CE must not probe EE endpoints');
      return normal(...args);
    });
    const context = await getMrApprovalContext(client, input);
    expect(context.isError).toBeUndefined();
    expect(JSON.parse(context.content[0]!.text)).toMatchObject({
      constraints_verified: true,
      can_approve: true,
      reauthentication_required: false,
      constraints_provider: 'gitlab-ce-18.11.12',
      constraint_capabilities: {
        author_restriction: 'not_applicable_ce',
        committer_restriction: 'not_applicable_ce',
        reauthentication: 'not_applicable_ce',
        approval_rules: 'not_applicable_ce',
      },
    });
  });
  it.each([
    { version: '18.11.12', revision: 'unknown', enterprise: false },
    { version: '18.11.13', revision: '592c6ce238b', enterprise: false },
    { version: '18.11.12', revision: '592c6ce238b' },
    { version: '18.11.12', revision: '592c6ce238b', enterprise: true },
  ])('does not infer CE capabilities from a 404 or an unverified identity %#', async (version) => {
    const { client, f } = fixture();
    f.settingsMissing = true;
    const normal = vi.mocked(client.request).getMockImplementation()!;
    vi.mocked(client.request).mockImplementation(async (...args) =>
      args[0] === 'version' ? success(version) : normal(...args),
    );
    const context = await getMrApprovalContext(client, input);
    expect(JSON.parse(context.content[0]!.text).constraints_verified).toBe(false);
  });
  it('does not treat someone else approval as approval by the current actor', async () => {
    vi.stubEnv('MCP_CAPABILITY_PROFILE', 'mr_approver');
    vi.stubEnv('GITLAB_APPROVAL_WRITE_ENABLED', 'true');
    const { client, f } = fixture();
    const normal = vi.mocked(client.request).getMockImplementation()!;
    vi.mocked(client.request).mockImplementation(async (...args) => {
      if (args[0] === 'version')
        return success({ version: '18.11.12', revision: '592c6ce238b', enterprise: false });
      if (args[0].endsWith('/approvals'))
        return success({
          approved: true,
          user_has_approved: f.approved,
          user_can_approve: !f.approved,
          approved_by: [{ user: { id: 99 } }, ...(f.approved ? [{ user: { id: 83 } }] : [])],
        });
      return normal(...args);
    });
    const result = await approveMrRevisionChecked(client, input);
    expect(result.isError).toBeUndefined();
    expect(f.posts).toHaveLength(1);
    expect(f.approved).toBe(true);
    expect((await approveMrRevisionChecked(client, input)).isError).toBeUndefined();
    expect(f.posts).toHaveLength(1);
  });
});

describe('approval endpoint failure classification', () => {
  it.each([
    [401, 'authentication_failed'],
    [403, 'authorization_failed'],
    [404, 'not_found_unknown_cause'],
    [503, 'unavailable_unknown_cause'],
  ] as const)('preserves %s without inventing CE capabilities', async (status, want) => {
    const { client } = fixture();
    const normal = vi.mocked(client.request).getMockImplementation()!;
    vi.mocked(client.request).mockImplementation(async (...args) =>
      args[0].endsWith('/merge_request_approval_setting')
        ? failure(createError('GITLAB_API_ERROR', 'unavailable', { status }))
        : normal(...args),
    );
    const result = await getMrApprovalContext(client, input);
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({
      constraints_verified: false,
      endpoint_statuses: { settings: want },
    });
  });
  it('fails closed when effective CE eligibility is false', async () => {
    vi.stubEnv('MCP_CAPABILITY_PROFILE', 'mr_approver');
    vi.stubEnv('GITLAB_APPROVAL_WRITE_ENABLED', 'true');
    const { client, f } = fixture();
    f.canApprove = false;
    const normal = vi.mocked(client.request).getMockImplementation()!;
    vi.mocked(client.request).mockImplementation(async (...args) =>
      args[0] === 'version'
        ? success({ version: '18.11.12', revision: '592c6ce238b', enterprise: false })
        : normal(...args),
    );
    expect((await approveMrRevisionChecked(client, input)).isError).toBe(true);
    expect(f.posts).toEqual([]);
  });
});
