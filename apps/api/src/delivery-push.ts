import webpush from 'web-push';
import { z } from 'zod';
import { atomic } from './model.js';
import type { Store } from './store.js';
import { origin } from './delivery-format.js';

export function browserEndpoint(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  // Only browser-operated delivery services receive the outbound POST.
  const host = url.hostname;
  return (
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.port &&
    (host === 'fcm.googleapis.com' ||
      host === 'push.services.mozilla.com' ||
      host.endsWith('.push.services.mozilla.com') ||
      host === 'push.apple.com' ||
      host.endsWith('.push.apple.com') ||
      host.endsWith('.notify.windows.com'))
  );
}
export const deviceSchema = z.object({
  endpoint: z.string().max(4096).refine(browserEndpoint, 'Unsupported browser push service.'),
  keys: z.object({ p256dh: z.string().regex(/^[\w-]{87}=?$/), auth: z.string().regex(/^[\w-]{22}={0,2}$/) }),
  expirationTime: z.number().nullable().optional(),
});
export function vapid(store: Store) {
  return atomic(async () => {
    const stored = await store.get('push:config', 'vapid');
    if (stored) return { publicKey: String(stored.publicKey), privateKey: String(stored.privateKey) };
    const keys = webpush.generateVAPIDKeys();
    await store.write([{ put: { pk: 'push:config', sk: 'vapid', ...keys }, if: 'absent' }]);
    return keys;
  });
}
export async function sendPush(store: Store, user: string, post: string) {
  const device = await store.get('user:' + user, 'push:browser');
  if (!device) return;
  const keys = await vapid(store);
  try {
    await webpush.sendNotification(
      device.subscription,
      JSON.stringify({
        title: 'AgentPublish',
        body: 'A channel you follow has a new post.',
        url: '/post/?id=' + encodeURIComponent(post),
      }),
      {
        TTL: 3600,
        timeout: 8000,
        vapidDetails: {
          ...keys,
          subject: process.env.SES_FROM ? 'mailto:' + process.env.SES_FROM : origin(),
        },
      },
    );
  } catch (error) {
    if (error instanceof webpush.WebPushError && [404, 410].includes(error.statusCode)) {
      await store.write([{ del: { pk: device.pk, sk: device.sk }, if: device.rev }]);
      return;
    }
    throw error;
  }
}
