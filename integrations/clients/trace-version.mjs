// Test fixture only. Capture the protocol revision header from subsequent requests.
import { subscribe } from 'node:diagnostics_channel';
import { appendFileSync } from 'node:fs';

subscribe('http.server.request.start', ({ request }) => {
  const revision = request.headers['mcp-protocol-version'];
  if (request.url === '/mcp' && typeof revision === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(revision)) {
    appendFileSync(process.env.PROBE_REVISION_FILE, revision + '\n', { mode: 0o600 });
  }
});
