import { z } from 'zod';
import { type GitLabClient } from './client.js';
import { type AppError, type Result } from '../utils/errors.js';

const setting = z.object({ value: z.boolean() });
const settingsSchema = z.object({
  allow_author_approval: setting,
  allow_committer_approval: setting,
  require_reauthentication_to_approve: setting,
});
const rulesSchema = z.object({
  rules: z.array(
    z.object({
      id: z.number().int().positive(),
      approved: z.boolean(),
      approvals_required: z.number().int().nonnegative(),
      eligible_approvers: z.array(z.object({ id: z.number().int().positive() })),
      contains_hidden_groups: z.boolean(),
    }),
  ),
});
const versionSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  revision: z.string().optional(),
  enterprise: z.boolean(),
});
const unknownCapabilities = {
  author_restriction: 'unknown',
  committer_restriction: 'unknown',
  reauthentication: 'unknown',
  approval_rules: 'unknown',
};

function endpointStatus(result: Result<unknown, AppError>, valid: boolean): string {
  if (result.ok) return valid ? 'available' : 'invalid_response';
  if (result.error.context?.status === 401) return 'authentication_failed';
  if (result.error.context?.status === 403) return 'authorization_failed';
  if (result.error.context?.status === 404) return 'not_found_unknown_cause';
  return 'unavailable_unknown_cause';
}

export interface ApprovalConstraints {
  verified: boolean;
  eligible: boolean;
  reauthenticationRequired: boolean | null;
  provider: string;
  capabilities: Record<string, string>;
  instance: { version: string; revision?: string; enterprise: boolean } | null;
  endpointStatuses: Record<string, string>;
  reason: string | null;
}

/** Source-backed capability interpretation, never an execution grant or policy bypass. */
export async function readApprovalConstraints(
  client: GitLabClient,
  input: { projectId: string; mrIid: number },
  actorId: number,
  authorId: number,
): Promise<ApprovalConstraints> {
  const versionResult = await client.request<unknown>('version', {}, 0);
  const version = versionSchema.safeParse(versionResult.ok ? versionResult.value : null);
  const unknown = {
    verified: false,
    eligible: false,
    reauthenticationRequired: null as boolean | null,
    provider: 'unverified',
    capabilities: unknownCapabilities,
    instance: version.success ? version.data : null,
    endpointStatuses: { version: endpointStatus(versionResult, version.success) } as Record<
      string,
      string
    >,
    reason: 'Installed GitLab capabilities could not be verified',
  };
  if (!version.success) return unknown;
  // Exact CE source: gitlab-org/gitlab-foss commit 592c6ce238b6ade2469aaf1bb7e6adb9921aba95.
  // Entity and ApprovalService use the same eligible_for_approval_by? predicate.
  const knownCe =
    version.data.enterprise === false &&
    version.data.version === '18.11.12' &&
    ['592c6ce238b', '592c6ce238b6ade2469aaf1bb7e6adb9921aba95'].includes(
      version.data.revision ?? '',
    );
  if (knownCe)
    return {
      ...unknown,
      verified: true,
      eligible: true,
      reauthenticationRequired: false,
      provider: 'gitlab-ce-18.11.12',
      reason: null,
      capabilities: {
        author_restriction: 'not_applicable_ce',
        committer_restriction: 'not_applicable_ce',
        reauthentication: 'not_applicable_ce',
        approval_rules: 'not_applicable_ce',
      },
      endpointStatuses: {
        ...unknown.endpointStatuses,
        settings: 'not_requested_ce',
        rules: 'not_requested_ce',
      },
    };
  if (version.data.enterprise !== true) return unknown;
  const settingsResult = await client.request<unknown>(
    `projects/${input.projectId}/merge_request_approval_setting`,
    {},
    0,
  );
  const rulesResult = await client.request<unknown>(
    `projects/${input.projectId}/merge_requests/${input.mrIid}/approval_state`,
    {},
    0,
  );
  const settings = settingsSchema.safeParse(settingsResult.ok ? settingsResult.value : null);
  const rules = rulesSchema.safeParse(rulesResult.ok ? rulesResult.value : null);
  const endpointStatuses = {
    ...unknown.endpointStatuses,
    settings: endpointStatus(settingsResult, settings.success),
    rules: endpointStatus(rulesResult, rules.success),
  };
  if (!settings.success || !rules.success) return { ...unknown, endpointStatuses };
  const authorAllowed = settings.data.allow_author_approval.value || authorId !== actorId;
  const rulesAllow =
    rules.data.rules.every((rule) => rule.approved || !rule.contains_hidden_groups) &&
    (rules.data.rules.every((rule) => rule.approved) ||
      rules.data.rules.some((rule) => rule.eligible_approvers.some((user) => user.id === actorId)));
  return {
    ...unknown,
    verified: true,
    eligible: authorAllowed && rulesAllow,
    reauthenticationRequired: settings.data.require_reauthentication_to_approve.value,
    provider: 'gitlab-ee-api',
    reason: null,
    endpointStatuses,
    capabilities: {
      author_restriction: 'server_setting',
      committer_restriction: 'effective_server_eligibility',
      reauthentication: 'server_setting',
      approval_rules: 'server_rules',
    },
  };
}
