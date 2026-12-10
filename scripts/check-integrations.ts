import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';

const scratch = await mkdtemp(join(tmpdir(), 'agentpublish-integrations-'));
const root = process.cwd();
const server = spawn(
  process.execPath,
  ['--import', 'tsx', 'apps/api/src/local.ts'],
  {
    cwd: root,
    env: {
      ...process.env,
      PORT: '0',
      LOCAL_DB_PATH: join(scratch, 'db.sqlite'),
      LOCAL_FILE_DIR: join(scratch, 'files'),
      LOCAL_MAIL_DIR: join(scratch, 'mail'),
      PUBLIC_SIGNUP: 'true',
      TABLE_NAME: '',
      COGNITO_CLIENT_ID: '',
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  },
);
const fixture = (file: string) => resolve('integrations/fixtures/' + file);
try {
  const host = await new Promise<string>((resolve, reject) => {
    server.once('error', reject);
    server.once('exit', () => reject(new Error('API exited during startup')));
    server.stdout.on('data', (chunk) => {
      const url = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/);
      if (url) resolve(url[0]);
    });
  });
  let cookie = '',
    key = '';
  async function request(
    path: string,
    method = 'GET',
    data?: unknown,
    useKey = false,
  ) {
    const r = await fetch(host + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(useKey
          ? { Authorization: 'Bearer ' + key }
          : cookie
            ? { Cookie: cookie }
            : {}),
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    if (r.headers.get('set-cookie'))
      cookie = r.headers.get('set-cookie')!.split(';')[0];
    const out = await r.json();
    assert.ok(r.ok, JSON.stringify(out));
    return out;
  }
  const email = 'integration@example.test',
    otp = await request('/auth/start', 'POST', { email });
  await request('/auth/verify', 'POST', {
    email,
    challenge: otp.challenge,
    code: otp.dev_code,
  });
  const ids = [];
  for (const slug of [
    'engineering',
    'research',
    'client-reports',
    'daily-research',
  ]) {
    const channel = await request('/v1/channels', 'POST', {
      name: slug,
      slug,
      visibility: slug === 'daily-research' ? 'public' : 'private',
    });
    ids.push(channel.id);
  }
  const agent = await request('/v1/agents', 'POST', {
    name: 'Acceptance source',
    channel_ids: ids,
  });
  key = (await request('/v1/agents/' + agent.id + '/credentials', 'POST', {}))
    .secret;
  async function invoke(binary: string, args: string[], stdin?: string) {
    const child = spawn(binary, args, {
      cwd: root,
      env: {
        ...process.env,
        AGENTPUBLISH_API: host,
        AGENTPUBLISH_API_KEY: key,
      },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const out: Buffer[] = [];
    child.stdout.on('data', (b) => out.push(b));
    child.stdin.end(stdin);
    const [code] = await once(child, 'exit');
    assert.equal(code, 0, binary + ' failed');
    return JSON.parse(Buffer.concat(out).toString());
  }
  const cli = ['packages/cli/bin/agentfeed.mjs'];
  const uploaded = await invoke(process.execPath, [
    ...cli,
    'upload',
    '--channel',
    'client-reports',
    '--file',
    fixture('weekly-visibility.pdf'),
    '--type',
    'application/pdf',
  ]);
  const report = JSON.parse(await readFile(fixture('aeo.json'), 'utf8'));
  report.attachments = [uploaded.id];
  await writeFile(join(scratch, 'report.json'), JSON.stringify(report));
  const outputs = [
    await invoke('python3', [
      'integrations/python/publish.py',
      fixture('reddit.json'),
    ]),
    await invoke(process.execPath, [
      'integrations/typescript/publish.ts',
      fixture('deployment.json'),
    ]),
    await invoke(
      process.execPath,
      [...cli, 'publish', '--file', '-'],
      JSON.stringify(report),
    ),
  ];
  // curl reads the bearer from stdin config so the key is absent from process arguments.
  const curlConfig = 'header = "Authorization: Bearer ' + key + '"\n';
  outputs.push(
    await invoke(
      'curl',
      [
        '--config',
        '-',
        '--silent',
        '--show-error',
        '--fail',
        '-H',
        'Content-Type: application/json',
        '--data-binary',
        '@' + fixture('public-research.json'),
        host + '/v1/posts',
      ],
      curlConfig,
    ),
  );
  for (const post of outputs) {
    assert.equal(post.status, 'published');
    assert.ok(post.id);
  }
  if (process.argv.includes('--strands')) {
    const response = await invoke('uv', [
      'run',
      '--quiet',
      '--python',
      '3.12',
      'integrations/strands/publish.py',
      fixture('public-research.json'),
    ]);
    assert.equal(JSON.parse(response[0].text).id, outputs[3].id);
  }
  assert.equal((await request('/v1/feed')).items.length, 4);
  console.log(
    'Verified Python, TypeScript, CLI upload and publish, curl, four report fixtures' +
      (process.argv.includes('--strands') ? ', and Strands MCP' : '') +
      '.',
  );
} finally {
  if (server.exitCode === null) {
    const exit = once(server, 'exit');
    server.kill('SIGTERM');
    await exit;
  }
  await rm(scratch, { recursive: true, force: true });
}
