import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/app.js';
import { LocalStore } from '../src/store.js';

const store = new LocalStore(),
  app = createApp(store);
let host: string, cookie: string, key: string, channel: string, fixture: string;
let http: ReturnType<typeof serve>;
async function json(
  path: string,
  method = 'GET',
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const res = await fetch(host + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { res, body: await res.json().catch(() => null) };
}
before(async () => {
  fixture = await mkdtemp(join(tmpdir(), 'agentpublish-protocol-'));
  process.env.LOCAL_FILE_DIR = fixture;
  http = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const s = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, () =>
      resolve(s),
    );
  });
  const addr = http.address();
  assert.ok(addr && typeof addr === 'object');
  host = 'http://127.0.0.1:' + addr.port;
  process.env.PUBLIC_API_URL = host;
  process.env.PUBLIC_MCP_URL = host.replace('127.0.0.1', 'localhost') + '/api/mcp';
  const email = 'owner@example.test',
    challenge = (await json('/auth/start', 'POST', { email })).body;
  const verified = await json('/auth/verify', 'POST', {
    email,
    challenge: challenge.challenge,
    code: challenge.dev_code,
  });
  assert.equal(verified.res.status, 200);
  cookie = verified.res.headers.get('set-cookie')!.split(';')[0];
  channel = (
    await json('/v1/channels', 'POST', { name: 'Protocol test' }, { cookie })
  ).body.id;
  const agent = (
    await json(
      '/v1/agents',
      'POST',
      { name: 'Test source', channel_ids: [channel] },
      { cookie },
    )
  ).body;
  key = (
    await json(
      '/v1/agents/' + agent.id + '/credentials',
      'POST',
      {},
      { cookie },
    )
  ).body.secret;
  assert.ok(key && channel);
});
after(async () => {
  await new Promise<void>((resolve, reject) =>
    http.close((e) => (e ? reject(e) : resolve())),
  );
  store.close();
  await rm(fixture, { recursive: true, force: true });
});
test('Streamable HTTP initializes, discovers publishing and delivery tools and publishes a rich report', async () => {
  const client = new Client({ name: 'agentpublish-test', version: '1' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(host + '/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer ' + key } },
    }),
  );
  try {
    const tools = (await client.listTools()).tools;
    assert.equal(tools.length, 11);
    for (const name of ['send_email_to_me', 'send_email_to_channel']) {
      assert.ok(tools.find((tool) => tool.name === name)?.inputSchema.properties?.blocks);
    }
    const result = await client.callTool({
      name: 'publish_post',
      arguments: {
        channel,
        title: 'Browser checks passed',
        type: 'report',
        blocks: [{ type: 'metric', label: 'Passing checks', value: 48 }],
      },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result.content));
    const post = result.structuredContent as { id: string; status: string };
    assert.equal(post.status, 'published');
    assert.ok(post.id);
    const feed = await json('/v1/feed', 'GET', undefined, { cookie });
    assert.ok(feed.body.items.some((p: { id: string }) => p.id === post.id));
  } finally {
    await client.close();
  }
});
async function verifyOAuthTransport(path: '/mcp' | '/api/mcp') {
  const cb = 'http://127.0.0.1:3210/callback';
  process.env.OAUTH_CLIENTS = JSON.stringify({ probe: [cb] });
  const verifier = 'a'.repeat(64);
  const webResource = process.env.PUBLIC_MCP_URL!;
  const resource = path === '/api/mcp' ? webResource : host + '/mcp';
  const otherResource = path === '/api/mcp' ? host + '/mcp' : webResource;
  const first = await fetch(resource, { method: 'POST' });
  assert.equal(first.status, 401);
  const discoveryUrl = new URL(resource).origin + '/.well-known/oauth-protected-resource' + path;
  assert.equal(
    first.headers.get('www-authenticate'),
    `Bearer resource_metadata="${discoveryUrl}", scope="agent"`,
  );
  const metadata = await (await fetch(discoveryUrl)).json();
  assert.equal(metadata.resource, resource);
  assert.deepEqual(metadata.authorization_servers, [host]);
  const issuer = (await json('/.well-known/oauth-authorization-server')).body;
  assert.equal(issuer.issuer, host);
  assert.equal(issuer.authorization_endpoint, host + '/oauth/authorize');
  assert.equal(issuer.token_endpoint, host + '/oauth/token');
  const q = new URLSearchParams({
    client_id: 'probe',
    response_type: 'code',
    redirect_uri: cb,
    state: 'test-state',
    resource,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  const form = await fetch(host + '/oauth/authorize?' + q);
  assert.equal(form.status, 200);
  const nonce = form.headers.get('set-cookie')!.split(';')[0];
  const consent = await fetch(host + '/oauth/authorize', {
    method: 'POST',
    redirect: 'manual',
    headers: { Origin: host, Cookie: nonce },
    body: new URLSearchParams({ key, consent: nonce.split('=')[1] }),
  });
  assert.equal(consent.status, 302, await consent.text());
  const redirect = new URL(consent.headers.get('location')!);
  assert.equal(redirect.searchParams.get('state'), 'test-state');
  const grant = {
    client_id: 'probe',
    redirect_uri: cb,
    resource,
    grant_type: 'authorization_code',
    code_verifier: verifier,
    code: redirect.searchParams.get('code')!,
  };
  const exchange = async (params: Record<string, string>) =>
    fetch(host + '/oauth/token', {
      method: 'POST',
      body: new URLSearchParams(params),
    });
  assert.equal(
    (await exchange({ ...grant, resource: host + '/different' })).status,
    400,
  );
  assert.equal((await exchange({ ...grant, resource: otherResource })).status, 400);
  const exchanged = await exchange(grant);
  const out = await exchanged.json();
  assert.equal(exchanged.status, 200, JSON.stringify(out));
  assert.equal((await exchange(grant)).status, 400);
  const other = await fetch(otherResource, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + out.access_token },
  });
  assert.equal(other.status, 401);
  const client = new Client({ name: 'oauth-probe', version: '1' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(resource), {
      requestInit: { headers: { Authorization: 'Bearer ' + out.access_token } },
    }),
  );
  try {
    assert.equal((await client.listTools()).tools.length, 11);
  } finally {
    await client.close();
  }
  assert.equal(
    (
      await json('/v1/me', 'GET', undefined, {
        Authorization: 'Bearer ' + out.access_token,
      })
    ).res.status,
    403,
  );
}
for (const path of ['/mcp', '/api/mcp'] as const) {
  test(`OAuth discovery, consent, PKCE, audience binding and replay checks on ${path}`, () =>
    verifyOAuthTransport(path),
  );
}
test('an uploaded file stays private and matches its declared size and type', async () => {
  const bearer = { Authorization: 'Bearer ' + key },
    file = Buffer.from('%PDF-1.4\nSample report');
  const { body: created } = await json(
    '/v1/attachments/upload',
    'POST',
    {
      channel,
      name: 'report.pdf',
      content_type: 'application/pdf',
      size: file.length,
    },
    bearer,
  );
  assert.equal(created.upload.method, 'PUT');
  const wrong = await fetch(host + created.upload.url, {
    method: 'PUT',
    headers: bearer,
    body: 'wrong',
  });
  assert.equal(wrong.status, 422);
  const put = await fetch(host + created.upload.url, {
    method: 'PUT',
    headers: bearer,
    body: file,
  });
  assert.equal(put.status, 200);
  assert.equal(
    (await json(created.complete_url, 'POST', {}, bearer)).res.status,
    200,
  );
  assert.equal(
    (
      await json(
        '/v1/posts',
        'POST',
        { channel, title: 'PDF report', attachments: [created.id] },
        bearer,
      )
    ).res.status,
    201,
  );
  const download = '/v1/attachments/' + created.id + '/download';
  assert.equal((await fetch(host + download)).status, 404);
  assert.equal(
    await (await fetch(host + download, { headers: { cookie } })).text(),
    file.toString(),
  );
});
test('OTP expires after use, session refresh and logout work, foreign origins are denied', async () => {
  const email = 'test@example.test';
  const start = await json('/auth/start', 'POST', { email });
  const challenge = start.body.challenge,
    code = start.body.dev_code;
  assert.equal(
    (await json('/auth/verify', 'POST', { email, challenge, code: '000000' }))
      .res.status,
    401,
  );
  const auth = await json('/auth/verify', 'POST', { email, challenge, code });
  assert.equal(auth.res.status, 200);
  assert.equal(
    (await json('/auth/verify', 'POST', { email, challenge, code })).res.status,
    401,
  );
  const cookie = auth.res.headers.get('set-cookie')!.split(';')[0];
  assert.equal(
    (await json('/auth/refresh', 'POST', {}, { cookie })).res.status,
    200,
  );
  assert.equal(
    (
      await json(
        '/auth/logout',
        'POST',
        {},
        { cookie, Origin: 'https://another.example' },
      )
    ).res.status,
    403,
  );
  assert.equal(
    (await json('/auth/logout', 'POST', {}, { cookie })).res.status,
    200,
  );
  assert.equal(
    (await json('/v1/me', 'GET', undefined, { cookie })).res.status,
    401,
  );
});
