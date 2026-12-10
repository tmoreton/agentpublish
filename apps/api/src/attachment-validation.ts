import { fail, guard } from './model.js';
import type { Store, Op, Row } from './store.js';

type FileBlock = { type: string; attachment_id?: string };
export function attachmentIds(
  post: Row | { attachments?: string[]; blocks?: FileBlock[] },
): string[] {
  return [
    ...new Set([
      ...(post.attachments ?? []),
      ...(post.blocks ?? []).flatMap((block: FileBlock) =>
        block.type === 'attachment' && block.attachment_id ? [block.attachment_id] : [],
      ),
    ]),
  ];
}

// Publish and edit commit these reference changes in their post transaction.
export async function attachmentReferences(
  store: Store,
  channelId: string,
  agentId: string,
  postId: string,
  previous: string[],
  next: string[],
): Promise<Op[]> {
  if (next.length > 20)
    fail(400, 'too_many_attachments', 'A post can contain at most 20 distinct files.');
  const newIds = new Set(next),
    oldIds = new Set(previous),
    sk = 'post:' + postId;
  const operations: Op[] = previous
    .filter((id) => !newIds.has(id))
    .map((id) => ({ del: { pk: 'attachment:' + id, sk } }));
  for (const id of newIds) {
    const pk = 'attachment:' + id,
      record = await store.get(pk, 'meta');
    if (!record || record.status !== 'ready' || record.channel_id !== channelId)
      fail(400, 'invalid_attachment', 'Select a completed attachment from this channel.');
    if (
      record.agent_id !== agentId &&
      !oldIds.has(id) &&
      !(await store.query(pk, { prefix: 'post:', limit: 1 })).items.length
    )
      fail(403, 'unpublished_attachment', 'Only the uploading agent can publish a new file.');
    if (!oldIds.has(id) || !(await store.get(pk, sk)))
      operations.push(guard(record), { put: { pk, sk, post_id: postId } });
  }
  return operations;
}
