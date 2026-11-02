import { z } from 'zod';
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

export const createMrDiscussionReplySchema = discussionWriteSchema.extend({
  body: z
    .string()
    .min(1)
    .max(5000)
    .describe('Reply body, including a stable workflow marker when available'),
});

export async function createMrDiscussionReply(
  client: GitLabClient,
  input: z.infer<typeof createMrDiscussionReplySchema>,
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
    const marker = input.body.match(/<!-- UER-RES\/v1:[A-Za-z0-9._:-]+ -->/g);
    if (marker && marker.length !== 1)
      return writeError('INVALID_INPUT', 'Reply must have exactly one stable resolution marker');
    const matches = (notes: typeof before.value.notes) =>
      notes.filter(
        (note) =>
          note.body === input.body || (marker?.[0] !== undefined && note.body.includes(marker[0])),
      );
    const existing = matches(before.value.notes);
    if (existing.length) {
      const note = existing[0];
      if (
        !note ||
        existing.length !== 1 ||
        note.body !== input.body ||
        note.author.id !== context.actorId
      )
        return writeError(
          'DUPLICATE_REPLY_CONFLICT',
          'Existing reply marker or content cannot be trusted',
        );
      return writeResult({
        ...note,
        discussion_id: input.discussionId,
        verified: true,
        already_exists: true,
      });
    }
    const response = await client.request<{ id: number }>(
      `${discussionPath(input)}/notes`,
      {
        method: 'POST',
        body: JSON.stringify({ body: input.body }),
      },
      0,
    );
    // A failed or malformed response can follow a committed POST. Never repeat it blindly.
    const fresh = await readDiscussion(client, input);
    if (!fresh.value)
      return writeError(
        'UNKNOWN_POST_OUTCOME',
        'Reply read-after-write unavailable; reconcile discussion before retrying',
      );
    const found = matches(fresh.value.notes);
    const note = found[0];
    if (
      found.length !== 1 ||
      !note ||
      note.body !== input.body ||
      note.author.id !== context.actorId ||
      (response.ok && response.value?.id !== note.id)
    )
      return writeError(
        'UNKNOWN_POST_OUTCOME',
        'Reply POST cannot be verified; reconcile discussion before retrying',
      );
    return writeResult({
      ...note,
      discussion_id: input.discussionId,
      verified: true,
      reconciled: !response.ok,
    });
  });
}
