import { Hono } from 'hono';
import { z } from 'zod';
import { mkdir, readFile, rename, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  S3Client,
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  atomic,
  create,
  fail,
  guard,
  input,
  missing,
  profile,
  remove,
  required,
  resolveChannel,
  row,
  uid,
  update,
  wsPk,
  type Ctx,
} from './model.js';
import type { Store, Row, Op } from './store.js';
import { attachmentIds } from './attachment-validation.js';
import type { Env } from './env.js';

const s3 = new S3Client({}),
  bucket = () => process.env.ATTACHMENT_BUCKET;
const types = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'text/plain',
  'text/csv',
  'application/json',
] as const;
const maxSize = 10 * 1024 * 1024,
  localDir = () => resolve(process.env.LOCAL_FILE_DIR ?? '.local/files');
const staged = (r: Row) => 'staging/' + r.workspace_id + '/' + r.id,
  final = (r: Row) => 'files/' + r.workspace_id + '/' + r.id;
const idx = (w: string) => 'files:' + w;
function checkBytes(bytes: Uint8Array, mime: string) {
  const b = Buffer.from(bytes);
  let ok: boolean;
  if (mime === 'application/pdf') ok = b.subarray(0, 5).toString() === '%PDF-';
  else if (mime === 'image/png')
    ok = b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
  else if (mime === 'image/jpeg') ok = b[0] === 255 && b[1] === 216 && b[2] === 255;
  else {
    try {
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(b);
      if (mime === 'application/json') JSON.parse(decoded);
      ok = !decoded.includes('\0');
    } catch {
      ok = false;
    }
  }
  if (!ok) fail(422, 'file_type_mismatch', 'File contents do not match the declared type.');
}
// The API Lambda has a 28-second timeout. A longer persisted lease also covers a
// delayed worker and lets a later request recover after process termination.
const leaseMs = 120_000;
async function erase(store: Store, id: string, expiredOnly = false) {
  const r = await atomic(async () => {
    const record = await profile(store, 'attachment:' + id);
    if (!record) return;
    if (expiredOnly && (record.status === 'ready' || record.expires_at > Date.now())) return;
    if (record.lease_until > Date.now()) {
      if (expiredOnly) return;
      fail(409, 'upload_in_progress', 'A file transfer is finishing. Retry the deletion shortly.');
    }
    if (record.status !== 'deleting') await store.write([update(record, { status: 'deleting' })]);
    return record;
  });
  if (!r) return;
  const Bucket = bucket();
  if (Bucket) {
    for (const Key of [staged(r), final(r)])
      await s3.send(new DeleteObjectCommand({ Bucket, Key }));
  } else
    await Promise.all(
      [r.id, r.id + '.part'].map((name) => rm(join(localDir(), name), { force: true })),
    );
  for (;;) {
    const refs = await store.query(r.pk, { prefix: 'post:', limit: 40 });
    if (!refs.items.length) break;
    await store.write(refs.items.map((ref) => ({ del: { pk: ref.pk, sk: ref.sk } })));
  }
  await atomic(async () => {
    const record = await profile(store, r.pk);
    if (!record) return;
    const usage = await profile(store, 'storage:' + r.workspace_id);
    await store.write([
      remove(record),
      { del: { pk: idx(r.workspace_id), sk: r.id } },
      { del: { pk: idx(r.workspace_id) + ':pending', sk: r.pending_key } },
      ...(usage ? [update(usage, { bytes: Math.max(0, usage.bytes - r.size) })] : []),
    ]);
  });
}
export async function deleteWorkspaceFiles(store: Store, workspaceId: string) {
  for (;;) {
    const files = await store.query(idx(workspaceId), { limit: 30 });
    if (!files.items.length) break;
    for (const f of files.items) await erase(store, f.sk);
  }
}
async function editFile(c: Ctx, id: string, complete: boolean, write: (r: Row) => Promise<void>) {
  const store = c.get('store'),
    lease = uid();
  const r = await atomic(async () => {
    const record = await profile(store, 'attachment:' + id);
    if (!record || record.status === 'deleting') missing();
    const access = await resolveChannel(c, record.channel_id, 'publish');
    if (record.agent_id !== access.agent?.id) missing();
    if (record.status === 'ready') {
      if (complete) return record;
      fail(409, 'file_complete', 'File already completed.');
    }
    if (record.expires_at <= Date.now()) fail(410, 'upload_expired', 'Request a new upload.');
    if (record.lease_until > Date.now())
      fail(409, 'upload_in_progress', 'Another file transfer is running. Retry shortly.');
    const workspace = await required(store, wsPk(record.workspace_id));
    await store.write([
      guard(workspace),
      guard(access.channel),
      guard(access.agent!),
      guard(access.key!),
      update(record, { lease, lease_until: Date.now() + leaseMs }),
    ]);
    return record;
  });
  if (r.status === 'ready') return r;
  try {
    await write(r);
    const current = await required(store, r.pk);
    if (current.lease !== lease) fail(409, 'upload_changed', 'Retry the file transfer.');
    const operations: Op[] = [
      update(current, { status: complete ? 'ready' : 'pending', lease: null, lease_until: 0 }),
    ];
    if (complete)
      operations.push({ del: { pk: idx(r.workspace_id) + ':pending', sk: r.pending_key } });
    await store.write(operations);
  } catch (error) {
    const current = await profile(store, r.pk);
    if (current?.lease === lease)
      await store.write([update(current, { lease: null, lease_until: 0 })]);
    throw error;
  }
  return r;
}
export const attachments = new Hono<Env>();
attachments.post('/v1/attachments/upload', async (c) => {
  const body = await input(
    c,
    z.object({
      channel: z.string().min(1),
      name: z
        .string()
        .trim()
        .min(1)
        .max(150)
        .regex(/^[^/\\\x00-\x1f\x7f]+$/),
      content_type: z.enum(types),
      size: z.number().int().positive().max(maxSize),
    }),
  );
  const { channel, agent, key } = await resolveChannel(c, body.channel, 'publish'),
    store = c.get('store');
  const w = channel.workspace_id,
    id = uid(),
    expires_at = Date.now() + 15 * 60000,
    pending_key = expires_at + '#' + id;
  const r = row('attachment:' + id, 'meta', {
    id,
    workspace_id: w,
    agent_id: agent!.id,
    channel_id: channel.id,
    ...body,
    status: 'pending',
    expires_at,
    pending_key,
  });
  const expired = await store.query(idx(w) + ':pending', { before: Date.now() + '#', limit: 12 });
  for (const old of expired.items) await erase(store, old.id, true);
  await atomic(async () => {
    const workspace = await required(store, wsPk(w)),
      usage = await profile(store, 'storage:' + w),
      bytes = (usage?.bytes ?? 0) + body.size;
    if (bytes > workspace.limits.attachment_bytes)
      fail(429, 'storage_quota', 'Workspace attachment quota reached.');
    await store.write([
      guard(channel),
      guard(agent!),
      guard(key!),
      guard(workspace),
      { put: r, if: 'absent' },
      create(idx(w), id, { id }),
      create(idx(w) + ':pending', pending_key, { id }),
      usage ? update(usage, { bytes }) : create('storage:' + w, 'meta', { bytes }),
    ]);
  });
  const Bucket = bucket();
  const upload = Bucket
    ? {
        method: 'POST',
        ...(await createPresignedPost(s3, {
          Bucket,
          Key: staged(r),
          Expires: 900,
          Fields: { 'Content-Type': body.content_type },
          Conditions: [
            ['content-length-range', body.size, body.size],
            ['eq', '$Content-Type', body.content_type],
          ],
        })),
      }
    : { method: 'PUT', url: '/v1/attachments/' + id + '/bytes' };
  return c.json({ id, upload, complete_url: '/v1/attachments/' + id + '/complete' }, 201);
});
attachments.put('/v1/attachments/:id/bytes', async (c) => {
  if (bucket()) missing();
  const bytes = Buffer.from(await c.req.arrayBuffer());
  const r = await editFile(c, c.req.param('id'), false, async (record) => {
    if (bytes.length !== record.size) fail(422, 'wrong_size', 'Unexpected file size.');
    checkBytes(bytes, record.content_type);
    await mkdir(localDir(), { recursive: true, mode: 0o700 });
    const dest = join(localDir(), record.id);
    // A stopped process can leave a temporary file. A retry replaces that
    // temporary file and atomically publishes a complete local upload.
    await writeFile(dest + '.part', bytes, { mode: 0o600 });
    await rename(dest + '.part', dest);
  });
  return c.json({ id: r.id });
});
attachments.post('/v1/attachments/:id/complete', async (c) => {
  const Bucket = bucket();
  const r = await editFile(c, c.req.param('id'), true, async (r) => {
    if (Bucket) {
      const Key = staged(r),
        head = await s3.send(new HeadObjectCommand({ Bucket, Key }));
      if (head.ContentLength !== r.size || head.ContentType !== r.content_type)
        fail(422, 'invalid_file', 'Unexpected file size or type.');
      const textual = r.content_type.startsWith('text/') || r.content_type === 'application/json';
      const partial = await s3.send(
        new GetObjectCommand({
          Bucket,
          Key,
          Range: textual ? undefined : 'bytes=0-2047',
          IfMatch: head.ETag,
        }),
      );
      checkBytes(await partial.Body!.transformToByteArray(), r.content_type);
      await s3.send(
        new CopyObjectCommand({
          Bucket,
          Key: final(r),
          CopySource: Bucket + '/' + Key,
          CopySourceIfMatch: head.ETag,
        }),
      );
    } else {
      const bytes = await readFile(join(localDir(), r.id)).catch(() =>
        fail(422, 'upload_missing', 'Upload the file before completing it.'),
      );
      if (bytes.length !== r.size) fail(422, 'wrong_size', 'Unexpected file size.');
      checkBytes(bytes, r.content_type);
    }
  });
  if (Bucket) await s3.send(new DeleteObjectCommand({ Bucket, Key: staged(r) }));
  return c.json({ id: r.id, name: r.name, size: r.size, content_type: r.content_type });
});
attachments.get('/v1/attachments/:id/download', async (c) => {
  const store = c.get('store'),
    r = await required(store, 'attachment:' + c.req.param('id'));
  if (r.status !== 'ready') missing();
  const a = await resolveChannel(c, r.channel_id, 'read');
  if (!a.admin && a.agent?.id !== r.agent_id) {
    const refs = await store.query(r.pk, { prefix: 'post:', limit: 1 });
    if (!refs.items.length) {
      const postId = c.req.query('post_id'),
        post = postId ? await profile(store, 'post:' + postId) : undefined;
      if (!post || post.channel_id !== r.channel_id || !attachmentIds(post).includes(r.id))
        missing();
    }
  }
  const disposition =
      "attachment; filename*=UTF-8''" + encodeURIComponent(r.name).replace(/'/g, '%27'),
    Bucket = bucket();
  if (Bucket)
    return c.redirect(
      await getSignedUrl(
        s3,
        new GetObjectCommand({ Bucket, Key: final(r), ResponseContentDisposition: disposition }),
        { expiresIn: 60 },
      ),
    );
  return new Response(new Uint8Array(await readFile(join(localDir(), r.id))), {
    headers: { 'Content-Type': r.content_type, 'Content-Disposition': disposition },
  });
});
