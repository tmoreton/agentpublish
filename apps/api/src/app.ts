import { ampPath, ampRequest } from './checklists.js';
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Env } from './env.js';
import type { Store } from './store.js';
import { auth, rateLimit, sessions, sourceIp } from './auth.js';
import { agentConnections } from './agent-connections.js';
import { oauth } from './oauth.js';
import { apiOrigin } from './mcp-endpoints.js';
import { domain } from './domain.js';
import { bearer, type Ctx, errorResponse, site } from './model.js';
import { handleMcp } from './mcp.js';
import { attachments } from './attachments.js';
import { deliveryRoutes } from './delivery-routes.js';

export function createApp(store: Store) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('store', store);
    c.set('requestId', randomUUID());
    c.header('X-Request-Id', c.get('requestId'));
    c.header('Cache-Control', 'private, no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Frame-Options', 'DENY');
    const origin = c.req.header('Origin'),
      method = c.req.method,
      path = c.req.path;
    if (path === ampPath) return next();
    if (
      origin &&
      ![new URL(site()).origin, new URL(apiOrigin()).origin].includes(origin)
    )
      return c.json(
        { error: { code: 'origin_denied', message: 'Unrecognized origin.' } },
        403,
      );
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(method) &&
      (c.req.header('cookie') || path.startsWith('/auth/')) &&
      !origin &&
      !c.req.header('Authorization') &&
      !c.req
        .header('content-type')
        ?.toLowerCase()
        .startsWith('application/json')
    )
      return c.json(
        {
          error: {
            code: 'csrf_denied',
            message: 'Supply a same-origin request or a JSON request body.',
          },
        },
        403,
      );
    if (origin) {
      c.header('Access-Control-Allow-Origin', origin);
      c.header('Vary', 'Origin');
      c.header('Access-Control-Allow-Credentials', 'true');
      if (method === 'OPTIONS') {
        c.header(
          'Access-Control-Allow-Headers',
          'Authorization,Content-Type,MCP-Protocol-Version,X-Workspace-Id,Idempotency-Key',
        );
        c.header(
          'Access-Control-Allow-Methods',
          'GET,POST,PATCH,PUT,DELETE,OPTIONS',
        );
        return c.body(null, 204);
      }
    }
    if (path.startsWith('/auth/') || path.startsWith('/oauth/')) {
      await rateLimit(store, 'auth-ip:' + sourceIp(c), 120, 60);
    }
    if (
      c.req.header('Authorization')?.startsWith('Bearer af_oat_') &&
      path !== '/mcp' && path !== '/api/mcp'
    )
      return c.json(
        {
          error: {
            code: 'wrong_resource',
            message: 'This access token is scoped to MCP.',
          },
        },
        403,
      );
    return next();
  });
  app.use('*', async (c, next) =>
    bodyLimit({
      maxSize: c.req.path.endsWith('/bytes') ? 10 * 1024 * 1024 : 192 * 1024,
      onError: (c) =>
        c.json(
          {
            error: {
              code: 'body_too_large',
              message: 'Request body is too large.',
            },
          },
          413,
        ),
    })(c, next),
  );
  app.all(ampPath, ampRequest);
  app.use('*', sessions);
  // Apply credential restrictions even on a public or newly added route with no principal check of its own.
  const checkBearer = async (c: Ctx, next: () => Promise<void>) => {
    await bearer(c);
    await next();
  };
  app.use('/v1/*', checkBearer);
  app.get('/openapi.json', (c) => c.redirect(site() + '/openapi.json'));
  app.get('/health', (c) => c.json({ status: 'ok', service: 'AgentPublish' }));
  app.route('/', auth);
  app.route('/v1/agent-connections', agentConnections);
  app.route('/', oauth);
  app.route('/', attachments);
  app.route('/', deliveryRoutes);
  const agentRoutes = new Hono<Env>();
  agentRoutes.use('*', async (c, next) => {
    c.set('store', store);
    c.set('user', undefined);
    c.set('requestId', randomUUID());
    return next();
  });
  agentRoutes.use('/v1/*', checkBearer);
  agentRoutes.route('/', domain);
  for (const path of ['/mcp', '/api/mcp']) {
    app.all(path, (c) => handleMcp(c, async (req) => agentRoutes.fetch(req)));
  }
  app.route('/', domain);
  app.notFound((c) =>
    c.json(
      {
        error: { code: 'not_found', message: 'Route not found.' },
        request_id: c.get('requestId'),
      },
      404,
    ),
  );
  app.onError((e, c) => {
    try {
      return errorResponse(e, c);
    } catch {
      console.error(
        JSON.stringify({
          event: 'request_failed',
          request_id: c.get('requestId'),
          error_type: e.name,
        }),
      );
      return c.json(
        {
          error: { code: 'internal_error', message: 'Request failed.' },
          request_id: c.get('requestId'),
        },
        500,
      );
    }
  });
  return app;
}
