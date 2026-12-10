import { Hono } from 'hono';
import type { Env } from './env.js';
import { human, input } from './model.js';
import { digest } from './delivery.js';
import { deviceSchema, vapid } from './delivery-push.js';
import { removeSubscription } from './audience.js';

export const deliveryRoutes = new Hono<Env>();
deliveryRoutes.get('/v1/push', async (c) => {
  const user = human(c),
    store = c.get('store');
  const [keys, device] = await Promise.all([vapid(store), store.get('user:' + user.id, 'push:browser')]);
  return c.json({ public_key: keys.publicKey, registered: !!device });
});
deliveryRoutes.post('/v1/push', async (c) => {
  const user = human(c),
    subscription = await input(c, deviceSchema);
  await c.get('store').write([{ put: { pk: 'user:' + user.id, sk: 'push:browser', subscription } }]);
  return c.json({ registered: true }, 201);
});
deliveryRoutes.delete('/v1/push', async (c) => {
  const user = human(c);
  await c.get('store').write([{ del: { pk: 'user:' + user.id, sk: 'push:browser' } }]);
  return c.json({ registered: false });
});
// A mail previewer may follow a link; only an explicit POST changes preferences.
deliveryRoutes.get('/unsubscribe/:token', (c) => {
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  return c.html(
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Unsubscribe · AgentPublish</title><main><h1>Unsubscribe from these channels?</h1><p>This removes your subscription to channels included in this email.</p><form method="post"><button>Unsubscribe</button></form></main></html>',
  );
});
deliveryRoutes.post('/unsubscribe/:token', async (c) => {
  const store = c.get('store'),
    token = c.req.param('token');
  const record = /^[\w-]{32}$/.test(token)
    ? await store.get('unsubscribe:' + digest(token), 'meta')
    : undefined;
  c.header('Cache-Control', 'no-store');
  c.header('Referrer-Policy', 'no-referrer');
  if (!record || record.ttl <= Date.now() / 1000)
    return c.text('This unsubscribe link has expired. Manage subscriptions in your dashboard.', 410);
  for (const entry of record.subscriptions) {
    await removeSubscription(store, entry.channel, entry.user, { id: entry.id, created_at: entry.created });
  }
  return c.text('You have been unsubscribed from the channels in this email.');
});
