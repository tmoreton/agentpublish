import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
if (existsSync('.env')) process.loadEnvFile('.env');
for (const [name, fallback] of Object.entries({
  LOCAL_DB_PATH: '.local/agentpublish.sqlite',
  LOCAL_FILE_DIR: '.local/files',
  LOCAL_MAIL_DIR: '.local/mail',
})) {
  process.env[name] = resolve(process.env[name] || fallback);
}
process.env.AGENTFEED_LOCAL_API ??=
  'http://127.0.0.1:' + (process.env.PORT ?? 4000);
process.env.PUBLIC_ORIGIN ??= 'http://localhost:' + (process.env.WEB_PORT ?? '3000');
process.env.NEXT_PUBLIC_AGENTPUBLISH_ORIGIN ??= process.env.PUBLIC_ORIGIN;
const children = [
  spawn('pnpm', ['--dir', 'apps/api', 'dev'], { stdio: 'inherit' }),
  spawn('pnpm', ['--dir', 'apps/web', 'dev'], {
    stdio: 'inherit',
    env: { ...process.env, PORT: process.env.WEB_PORT ?? '3000' },
  }),
];
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
  process.exitCode = code;
}
children.forEach((child) => child.on('exit', (code) => stop(code ?? 1)));
process.on('SIGTERM', () => stop(0));
process.on('SIGINT', () => stop(0));
