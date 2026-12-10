/** Run against a disposable loopback Moto server. This script cannot address an AWS account. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  DynamoDBClient,
  CreateTableCommand,
  waitUntilTableExists,
} from '@aws-sdk/client-dynamodb';
import { S3Client, CreateBucketCommand } from '@aws-sdk/client-s3';
import { createApp } from '../src/app.js';
import { DynamoStore, Conflict } from '../src/store.js';

const endpoint = new URL(process.argv[2] ?? 'http://127.0.0.1:4599');
assert.equal(endpoint.hostname, '127.0.0.1');
assert.equal(endpoint.protocol, 'http:');
const suffix = randomUUID().slice(0, 8);
Object.assign(process.env, {
  AWS_REGION: 'us-east-1',
  AWS_ACCESS_KEY_ID: 'localmock',
  AWS_SECRET_ACCESS_KEY: 'localmock',
  AWS_ENDPOINT_URL_DYNAMODB: endpoint.origin,
  AWS_ENDPOINT_URL_S3: endpoint.origin,
  ATTACHMENT_BUCKET: 'attachments-' + suffix,
  PUBLIC_SIGNUP: 'true',
  COGNITO_CLIENT_ID: '',
  NODE_ENV: 'test',
});
const table = 'agentpublish-' + suffix,
  ddb = new DynamoDBClient({});
await ddb.send(
  new CreateTableCommand({
    TableName: table,
    BillingMode: 'PAY_PER_REQUEST',
    KeySchema: [
      { AttributeName: 'pk', KeyType: 'HASH' },
      { AttributeName: 'sk', KeyType: 'RANGE' },
    ],
    AttributeDefinitions: [
      { AttributeName: 'pk', AttributeType: 'S' },
      { AttributeName: 'sk', AttributeType: 'S' },
    ],
  }),
);
await waitUntilTableExists(
  { client: ddb, maxWaitTime: 45, minDelay: 1, maxDelay: 2 },
  { TableName: table },
);
await new S3Client({}).send(
  new CreateBucketCommand({ Bucket: process.env.ATTACHMENT_BUCKET }),
);
const store = new DynamoStore(table),
  app = createApp(store);
await store.write([
  { put: { pk: 'test', sk: 'A' }, if: 'absent' },
  { put: { pk: 'test', sk: 'B' }, if: 'absent' },
]);
await assert.rejects(
  store.write([
    { put: { pk: 'test', sk: 'A' }, if: 'absent' },
    { put: { pk: 'test', sk: 'C' }, if: 'absent' },
  ]),
  Conflict,
);
assert.equal(await store.get('test', 'C'), undefined);
assert.equal(
  (await store.query('test', { reverse: true, limit: 1 })).items[0].sk,
  'B',
);
assert.equal(
  (await store.query('test', { reverse: true, limit: 1, after: 'B' })).items[0]
    .sk,
  'A',
);
let cookie = '',
  key = '';
async function request(
  path: string,
  method = 'GET',
  body?: unknown,
  isAgent = false,
) {
  const response = await app.request(path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(isAgent ? { Authorization: 'Bearer ' + key } : { Cookie: cookie }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
  const data = await response.json();
  assert.ok(response.ok, JSON.stringify(data));
  return data;
}
const email = 'adapters@example.test',
  start = await request('/auth/start', 'POST', { email });
await request('/auth/verify', 'POST', {
  email,
  challenge: start.challenge,
  code: start.dev_code,
});
const channel = await request('/v1/channels', 'POST', { name: 'Reports' });
const agent = await request('/v1/agents', 'POST', {
  name: 'Adapter test',
  channel_ids: [channel.id],
});
key = (await request('/v1/agents/' + agent.id + '/credentials', 'POST', {}))
  .secret;
const bytes = Buffer.from('%PDF-1.4\nAdapter test');
const f = await request(
  '/v1/attachments/upload',
  'POST',
  {
    channel: channel.id,
    name: 'report.pdf',
    size: bytes.length,
    content_type: 'application/pdf',
  },
  true,
);
assert.equal(f.upload.method, 'POST');
const form = new FormData();
for (const [k, v] of Object.entries(f.upload.fields)) form.append(k, String(v));
form.append('file', new Blob([bytes]), 'report.pdf');
const target = new URL(f.upload.url);
assert.equal(target.hostname, '127.0.0.1');
const put = await fetch(target, { method: 'POST', body: form });
assert.ok(put.ok, await put.text());
await request(f.complete_url, 'POST', {}, true);
const post = await request(
  '/v1/posts',
  'POST',
  {
    channel: channel.id,
    title: 'Report',
    attachments: [f.id],
    idempotency_key: 'adapter',
  },
  true,
);
assert.equal((await request('/v1/feed')).items[0].id, post.id);
const signed = await app.request('/v1/attachments/' + f.id + '/download', {
  headers: { Cookie: cookie },
});
assert.equal(signed.status, 302);
const download = new URL(signed.headers.get('location')!);
assert.equal(download.hostname, '127.0.0.1');
assert.equal(await (await fetch(download)).text(), bytes.toString());
console.log(
  'DynamoDB transactions, conflict rollback, cursor queries, agent publishing, and S3 presigned upload, copy, and private download passed against Moto.',
);
