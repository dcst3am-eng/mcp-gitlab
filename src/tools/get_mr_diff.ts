import { z } from 'zod';
import { type GitLabClient } from '../gitlab/client.js';
import { type McpToolResult } from '../utils/errors.js';
import { type GitLabDiff } from '../gitlab/types.js';
import { log } from '../utils/logger.js';

export const getMrDiffSchema = z.object({
  projectId: z.string().describe('The ID or URL-encoded path of the project'),
  mrIid: z.number().describe('The internal ID of the merge request'),
});

export type GetMrDiffInput = z.infer<typeof getMrDiffSchema>;

/** Reliable check: a unified diff must start with a "diff --git" header on some line. */
const UNIFIED_DIFF_RE = /^diff --git /m;

export async function getMrDiff(
  client: GitLabClient,
  input: GetMrDiffInput,
): Promise<McpToolResult> {
  const { projectId, mrIid } = input;

  log.info(`Attempting to fetch raw diff for MR ${mrIid}`);

  const rawResult = await client.request<string>(
    `projects/${encodeURIComponent(projectId)}/merge_requests/${mrIid}.diff`,
    { headers: { Accept: 'text/plain' } },
    1,
    true,
    true,
  );

  if (rawResult.ok) {
    const diffText = rawResult.value;
    log.info(`Fetched raw response. Length: ${diffText.length} characters`);

    if (UNIFIED_DIFF_RE.test(diffText)) {
      log.info(`Successfully verified raw diff for MR ${mrIid}`);
      return { content: [{ type: 'text', text: diffText }] };
    } else {
      log.info(
        `Raw response for MR ${mrIid} is not a unified diff (possibly HTML or JSON). Falling back.`,
      );
      if (diffText.trim().length > 0) {
        log.debug(`Raw sample: ${diffText.trim().substring(0, 100)}`);
      }
    }
  }

  log.info(`Attempting to fetch structured diffs via API for MR ${mrIid}`);

  const result = await client.fetchAll<GitLabDiff>(
    `projects/${encodeURIComponent(projectId)}/merge_requests/${mrIid}/diffs`,
    {},
    true,
  );

  if (result.ok && result.value.length > 0) {
    const unifiedDiff = result.value
      .map((d) => {
        const header = `--- ${d.old_path}\n+++ ${d.new_path}\n`;
        const diffContent =
          d.diff || (d.truncated ? '[Diff truncated by GitLab due to size]' : '[No diff content]');
        return header + diffContent;
      })
      .join('\n');

    if (unifiedDiff.trim().length > 0) {
      log.info(`Successfully fetched diff via /diffs API for MR ${mrIid}`);
      return { content: [{ type: 'text', text: unifiedDiff }] };
    }
  }

  log.info(`Falling back to /changes API for MR ${mrIid}`);

  const changesResult = await client.request<{ changes: GitLabDiff[] }>(
    `projects/${encodeURIComponent(projectId)}/merge_requests/${mrIid}/changes`,
    {},
    3,
    false,
    false,
  );

  if (changesResult.ok && Array.isArray(changesResult.value.changes)) {
    const unifiedDiff = changesResult.value.changes
      .map((d) => {
        const header = `--- ${d.old_path}\n+++ ${d.new_path}\n`;
        // d.diff can be empty for binary files — fall back to a descriptive notice
        const diffContent =
          d.diff || (d.deleted_file ? '[Binary/deleted file]' : '[No diff content]');
        return header + diffContent;
      })
      .join('\n');

    if (unifiedDiff.trim().length > 0) {
      log.info(`Successfully fetched diff via /changes API for MR ${mrIid}`);
      return { content: [{ type: 'text', text: unifiedDiff }] };
    }
  }

  return {
    content: [
      {
        type: 'text',
        text: 'No changes found in this merge request or failed to fetch diff from all sources. If the MR is extremely large, GitLab may refuse to provide the diff via API.',
      },
    ],
  };
}
