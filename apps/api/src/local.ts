import { getRequestListener } from '@hono/node-server';
import { createServer } from 'node:http';
import { createApp } from './app.js';
import { createStore } from './store.js';
import { startLocalDelivery } from './delivery-local.js';

const store = createStore(),
  app = createApp(store),
  port = Number(process.env.PORT || 4000);
const listener = getRequestListener(async (req) => {
  const host = new URL(req.url).hostname;
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host))
    return new Response('Invalid local host', { status: 403 });
  return app.fetch(req);
});
const server = createServer(listener);
server.listen(port, '127.0.0.1', () => {
  const address = server.address();
  if (address && typeof address === 'object') {
    const origin = 'http://127.0.0.1:' + address.port;
    process.env.PUBLIC_API_URL ??= origin;
    console.log('AgentPublish API listening at ' + origin);
  }
});
const stop = startLocalDelivery(store);
process.on('SIGTERM', () => {
  stop();
  server.close();
});
