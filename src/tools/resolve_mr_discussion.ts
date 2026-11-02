import { type z } from 'zod';
import { type GitLabClient } from '../gitlab/client.js';
import { type McpToolResult } from '../utils/errors.js';
import {
  checkDiscussionRevision,
  checkDiscussionFreshness,
  discussionPath,
  discussionWriteAllowed,
  discussionWriteSchema,
  readDiscussion,
  withDiscussionWrite,
  writeError,
  writeResult,
} from '../utils/discussion_write.js';

export const resolveMrDiscussionSchema = discussionWriteSchema;
export async function resolveMrDiscussion(
  client: GitLabClient,
  input: z.infer<typeof resolveMrDiscussionSchema>,
): Promise<McpToolResult> {
  const denied = discussionWriteAllowed(input);
  if (denied) return denied;
  return withDiscussionWrite(input, async () => {
    const before = await readDiscussion(client, input);
    if (before.error) return before.error;
    const context = await checkDiscussionRevision(client, input);
    if (context.error) return context.error;
    const changed = await checkDiscussionFreshness(client, input, before.value);
    if (changed) return changed;
    const resolvable = before.value.notes.filter((note) => note.resolvable);
    if (!resolvable.length)
      return writeError('DISCUSSION_NOT_RESOLVABLE', 'Existing discussion is not resolvable');
    if (resolvable.every((note) => note.resolved === true))
      return writeResult({
        id: input.discussionId,
        resolved: true,
        verified: true,
        already_resolved: true,
      });
    await client.request<unknown>(
      discussionPath(input),
      {
        method: 'PUT',
        body: JSON.stringify({ resolved: true }),
      },
      0,
    );
    const fresh = await readDiscussion(client, input);
    const freshResolvable = fresh.value?.notes.filter((note) => note.resolvable);
    if (!freshResolvable?.length || !freshResolvable.every((note) => note.resolved === true))
      return writeError(
        'UNKNOWN_PUT_OUTCOME',
        'Resolution not verified; reread discussion before retrying',
      );
    return writeResult({
      id: input.discussionId,
      resolved: true,
      verified: true,
    });
  });
}
