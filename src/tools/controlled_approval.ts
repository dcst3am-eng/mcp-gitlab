import { readApprovalConstraints } from '../gitlab/approval_constraints.js';
import { z } from 'zod';
import { type GitLabClient } from '../gitlab/client.js';
import { type McpToolResult } from '../utils/errors.js';
import { getGitLabWriteContext } from './controlled_discussions.js';
import { discussionWriteSchema, writeError, writeResult } from '../utils/discussion_write.js';

const targetBranchBinding = {
  expectedTargetBranch: z
    .string()
    .min(1)
    .optional()
    .describe('Interactive only: bind the exact target branch name and allow its HEAD to advance'),
};
export const getMrApprovalContextSchema = discussionWriteSchema
  .pick({ projectId: true, mrIid: true })
  .extend(targetBranchBinding);
export const approveMrRevisionCheckedSchema = discussionWriteSchema
  .omit({ discussionId: true })
  .extend(targetBranchBinding);
type MrInput = z.infer<typeof getMrApprovalContextSchema>;
const userId = z.number().int().positive();
const approvalsSchema = z.object({
  user_can_approve: z.boolean(),
  user_has_approved: z.boolean(),
  approved_by: z.array(z.object({ user: z.object({ id: userId }) })),
});
const mrSchema = z.object({
  project_id: userId,
  iid: userId,
  state: z.string(),
  target_branch: z.string(),
  sha: z.string(),
  draft: z.boolean(),
  author: z.object({ id: userId }),
  detailed_merge_status: z.string(),
  diff_refs: z.object({ head_sha: z.string() }),
  head_pipeline: z.object({ id: userId, sha: z.string(), status: z.string() }).nullable(),
});
const contextSchema = z.object({
  project_id: userId,
  mr_iid: userId,
  target_branch: z.string().min(1),
  user: z.object({ id: userId, state: z.string(), locked: z.boolean() }),
  membership: z.object({
    user_id: userId,
    access_level: z.number().int(),
    state: z.string(),
  }),
  revision: discussionWriteSchema.shape.expectedRevision,
});
const apiPath = (input: MrInput) => `projects/${input.projectId}/merge_requests/${input.mrIid}`;
type ApprovalSnapshot = z.infer<typeof contextSchema>;
type ApprovalRevision = ApprovalSnapshot['revision'];

function branchBindingProfileError(input: MrInput): McpToolResult | undefined {
  if (
    input.expectedTargetBranch !== undefined &&
    process.env.MCP_CAPABILITY_PROFILE !== 'interactive'
  )
    return writeError(
      'INTERACTIVE_PROFILE_REQUIRED',
      'Expected target branch binding is only available in the interactive profile',
    );
  return undefined;
}

function sameApprovalRevision(
  observed: Record<string, unknown>,
  expected: ApprovalRevision,
  allowTargetAdvance: boolean,
): boolean {
  return Object.entries(expected).every(
    ([key, value]) =>
      (allowTargetAdvance && key === 'target_branch_head_sha') || observed[key] === value,
  );
}

function sameApprovalSnapshot(
  observed: ApprovalSnapshot,
  expected: ApprovalSnapshot,
  allowTargetAdvance: boolean,
): boolean {
  const { revision: observedRevision, ...observedIdentity } = observed;
  const { revision: expectedRevision, ...expectedIdentity } = expected;
  return (
    JSON.stringify(observedIdentity) === JSON.stringify(expectedIdentity) &&
    sameApprovalRevision(observedRevision, expectedRevision, allowTargetAdvance)
  );
}

export async function getMrApprovalContext(
  client: GitLabClient,
  input: MrInput,
): Promise<McpToolResult> {
  if (!getMrApprovalContextSchema.safeParse(input).success)
    return writeError('INVALID_INPUT', 'Numeric MR identity required');
  const profileError = branchBindingProfileError(input);
  if (profileError) return profileError;
  const observed = await getGitLabWriteContext(client, input);
  if (observed.isError) return observed;
  const identity = contextSchema.safeParse(JSON.parse(observed.content[0]?.text ?? '{}'));
  if (!identity.success)
    return writeError('APPROVAL_UNAVAILABLE', 'Current approval identity is incomplete');
  const ctx = identity.data;
  if (
    ctx.project_id !== Number(input.projectId) ||
    ctx.mr_iid !== input.mrIid ||
    ctx.membership.user_id !== ctx.user.id
  )
    return writeError('APPROVAL_UNAVAILABLE', 'Foreign approval identity');
  if (
    input.expectedTargetBranch !== undefined &&
    ctx.target_branch !== input.expectedTargetBranch
  )
    return writeError('STALE_REVIEW', 'MR target branch changed before approval');
  const path = apiPath(input);
  const mrResult = await client.request<unknown>(path);
  const approvals = await client.request<unknown>(`${path}/approvals`);
  if (!mrResult.ok || !approvals.ok)
    return writeError('APPROVAL_UNAVAILABLE', 'MR or approval state API unavailable');
  const mr = mrSchema.safeParse(mrResult.value);
  const state = approvalsSchema.safeParse(approvals.value);
  if (
    !mr.success ||
    !state.success ||
    mr.data.project_id !== ctx.project_id ||
    mr.data.iid !== ctx.mr_iid ||
    mr.data.target_branch !== ctx.target_branch ||
    mr.data.sha !== ctx.revision.head_sha
  )
    return writeError('APPROVAL_UNAVAILABLE', 'MR approval state is incomplete or changed');
  const constraints = await readApprovalConstraints(client, input, ctx.user.id, mr.data.author.id);
  const diffResult = await client.request<unknown>(
    `${path}/versions/${ctx.revision.diff_version_id}`,
  );
  const diff = z
    .object({
      id: userId,
      head_commit_sha: z.string(),
      patch_id_sha: z.string().regex(/^[0-9a-f]{40}$/),
    })
    .safeParse(diffResult.ok ? diffResult.value : null);
  const approvedBy = state.data.approved_by.map((entry) => entry.user.id);
  const consistent =
    state.data.user_has_approved === approvedBy.includes(ctx.user.id) &&
    new Set(approvedBy).size === approvedBy.length;
  const constraintsVerified = constraints.verified && consistent;
  const finalObserved = await getGitLabWriteContext(client, input);
  if (finalObserved.isError) return finalObserved;
  const finalIdentity = contextSchema.safeParse(JSON.parse(finalObserved.content[0]?.text ?? '{}'));
  if (
    !finalIdentity.success ||
    !sameApprovalSnapshot(finalIdentity.data, ctx, input.expectedTargetBranch !== undefined)
  )
    return writeError('STALE_REVIEW', 'MR revision or actor changed while evaluating approval');
  const canApprove =
    ctx.user.state === 'active' &&
    !ctx.user.locked &&
    ctx.membership.state === 'active' &&
    ctx.membership.access_level >= 30 &&
    constraintsVerified &&
    constraints.eligible &&
    (state.data.user_can_approve || approvedBy.includes(ctx.user.id));
  const ready =
    mr.data.sha === mr.data.diff_refs.head_sha &&
    diff.success &&
    diff.data.id === ctx.revision.diff_version_id &&
    diff.data.head_commit_sha === ctx.revision.head_sha &&
    !['checking', 'approvals_syncing', 'unchecked', 'preparing'].includes(
      mr.data.detailed_merge_status,
    );
  return writeResult({
    source: 'gitlab-api',
    checked_at: new Date().toISOString(),
    project_id: ctx.project_id,
    mr_iid: ctx.mr_iid,
    actor_id: ctx.user.id,
    ...finalIdentity.data.revision,
    target_branch: mr.data.target_branch,
    state: mr.data.state,
    draft: mr.data.draft,
    approval_ready: ready,
    constraints_verified: constraintsVerified,
    reauthentication_required: constraints.reauthenticationRequired,
    constraints_provider: constraints.provider,
    constraint_capabilities: constraints.capabilities,
    instance: constraints.instance,
    endpoint_statuses: constraints.endpointStatuses,
    user_can_approve: state.data.user_can_approve,
    can_approve: canApprove,
    approved_by: approvedBy,
    pipeline: mr.data.head_pipeline,
    // No review/coverage/CI assertions are synthesized from GitLab metadata.
    constraints_reason: constraintsVerified
      ? null
      : (constraints.reason ?? 'Approval state is inconsistent'),
  });
}

const pending = new Map<string, Promise<unknown>>();
export async function approveMrRevisionChecked(
  client: GitLabClient,
  input: z.infer<typeof approveMrRevisionCheckedSchema>,
): Promise<McpToolResult> {
  if (
    !['mr_approver', 'interactive'].includes(process.env.MCP_CAPABILITY_PROFILE ?? '') ||
    process.env.GITLAB_APPROVAL_WRITE_ENABLED !== 'true'
  )
    return writeError('WRITE_CAPABILITY_REQUIRED', 'Controlled approver capability unavailable');
  if (input.confirm !== true)
    return writeError('CONFIRMATION_REQUIRED', 'Explicit confirmation required');
  if (!approveMrRevisionCheckedSchema.safeParse(input).success)
    return writeError('INVALID_INPUT', 'Complete expected revision required');
  const profileError = branchBindingProfileError(input);
  if (profileError) return profileError;
  const key = apiPath(input);
  const allowTargetAdvance = input.expectedTargetBranch !== undefined;
  const previous = pending.get(key) ?? Promise.resolve();
  const run = previous
    .catch(() => undefined)
    .then(async () => {
      const before = await getMrApprovalContext(client, input);
      if (before.isError) return before;
      const value = JSON.parse(before.content[0]?.text ?? '{}') as Record<string, unknown>;
      if (!sameApprovalRevision(value, input.expectedRevision, allowTargetAdvance))
        return writeError('STALE_REVIEW', 'MR revision changed before approval');
      if (
        value.state !== 'opened' ||
        value.approval_ready !== true ||
        value.constraints_verified !== true ||
        value.can_approve !== true ||
        value.reauthentication_required !== false
      )
        return writeError(
          'APPROVAL_BLOCKED',
          'GitLab approval restrictions or synchronization prevent controlled approval',
        );
      const actor = value.actor_id as number;
      if ((value.approved_by as number[]).includes(actor))
        return writeResult({
          already_applied: true,
          approved_by_user_id: actor,
          head_sha: value.head_sha,
          verified: true,
        });
      // GitLab atomically compares SHA; never retry a mutating request at transport level.
      await client.request<unknown>(
        `${key}/approve`,
        {
          method: 'POST',
          body: JSON.stringify({ sha: input.expectedRevision.head_sha }),
        },
        0,
      );
      const after = await getMrApprovalContext(client, input);
      if (after.isError)
        return writeError(
          'UNKNOWN_POST_OUTCOME',
          'Approval reread unavailable; reconcile before retry',
        );
      const fresh = JSON.parse(after.content[0]?.text ?? '{}') as Record<string, unknown>;
      if (
        !sameApprovalRevision(fresh, input.expectedRevision, allowTargetAdvance) ||
        fresh.target_branch !== value.target_branch ||
        fresh.actor_id !== actor ||
        fresh.approval_ready !== true ||
        !(fresh.approved_by as number[]).includes(actor)
      )
        return writeError(
          'UNKNOWN_POST_OUTCOME',
          'Actual approval not verified at reviewed revision',
        );
      return writeResult({
        approved_by_user_id: actor,
        head_sha: fresh.head_sha,
        verified: true,
      });
    });
  pending.set(key, run);
  try {
    return await run;
  } finally {
    if (pending.get(key) === run) pending.delete(key);
  }
}
