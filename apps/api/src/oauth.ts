import OAuth2Server from '@node-oauth/oauth2-server';
import { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { html } from 'hono/html';
import { digest, token } from './auth-provider.js';
import { authenticateAgent, contactScope, create, emailRepliesAvailable, fail, personalReplyScope } from './model.js';
import { Conflict, type Store } from './store.js';
import type { Env } from './env.js';
import { apiOrigin, configuredMcpResource, directMcpResource, webMcpResource } from './mcp-endpoints.js';

function client(id: string): OAuth2Server.Client | undefined {
  const clients: Record<string, string[]> = JSON.parse(
    process.env.OAUTH_CLIENTS ?? '{}',
  );
  if (!Object.hasOwn(clients, id) || !Array.isArray(clients[id])) return;
  return {
    id,
    grants: ['authorization_code'],
    redirectUris: clients[id].filter((uri) => {
      try {
        const u = new URL(uri);
        return (
          !u.hash &&
          (u.protocol === 'https:' ||
            (u.protocol === 'http:' &&
              ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)))
        );
      } catch {
        return false;
      }
    }),
  };
}
function server(store: Store, resource: string) {
  const model: OAuth2Server.AuthorizationCodeModel = {
    getClient: async (id) => client(id),
    validateScope: async (_user, _client, scopes) =>
      !scopes?.length || scopes.every((v) => v === 'agent') ? ['agent'] : false,
    generateAccessToken: async () => 'af_oat_' + token(),
    getAccessToken: async () => false,
    saveAuthorizationCode: async (code, client, user) => {
      const { authorizationCode, expiresAt, ...attributes } = code;
      await store.write([
        create('oauth:code:' + digest(authorizationCode), 'meta', {
          ...attributes,
          expiresAt: expiresAt.getTime(),
          ttl: Math.ceil(expiresAt.getTime() / 1000),
          client_id: client.id,
          user,
        }),
      ]);
      return { ...code, client, user };
    },
    getAuthorizationCode: async (code) => {
      const r = await store.get('oauth:code:' + digest(code), 'meta'),
        cl = r && client(r.client_id);
      if (!r || !cl || (r.user.resource ?? directMcpResource()) !== resource) return false;
      return {
        ...r,
        authorizationCode: code,
        expiresAt: new Date(r.expiresAt),
        redirectUri: r.redirectUri,
        client: cl,
        user: r.user,
      };
    },
    revokeAuthorizationCode: async (code) => {
      try {
        await store.write([{ del: { pk: code.pk, sk: 'meta' }, if: code.rev }]);
        return true;
      } catch (e) {
        if (e instanceof Conflict) return false;
        throw e;
      }
    },
    saveToken: async (t, client, user) => {
      const expires_at = t.accessTokenExpiresAt!.getTime();
      await store.write([
        create('OAUTH#TOKEN#' + digest(t.accessToken), 'META', {
          credential_hash: user.credential_hash,
          ...(user.contact_epoch && { contact_epoch: user.contact_epoch }),
          ...(user.reply_epoch && { reply_epoch: user.reply_epoch }),
          resource,
          expires_at,
          ttl: Math.ceil(expires_at / 1000),
        }),
      ]);
      return {
        accessToken: t.accessToken,
        accessTokenExpiresAt: t.accessTokenExpiresAt,
        scope: ['agent'],
        client,
        user,
      };
    },
  };
  return new OAuth2Server({
    model,
    accessTokenLifetime: 3600,
    authorizationCodeLifetime: 120,
    requirePKCE: true,
    requireClientAuthentication: { authorization_code: false },
  });
}
export const oauth = new Hono<Env>();
for (const [path, resource] of [
  ['/.well-known/oauth-protected-resource', directMcpResource],
  ['/.well-known/oauth-protected-resource/mcp', directMcpResource],
  ['/.well-known/oauth-protected-resource/api/mcp', webMcpResource],
] as const) {
  oauth.get(path, (c) =>
    c.json({
      resource: resource(),
      authorization_servers: [apiOrigin()],
      scopes_supported: ['agent'],
      bearer_methods_supported: ['header'],
    }),
  );
}
oauth.get('/.well-known/oauth-authorization-server', (c) =>
  c.json({
    issuer: apiOrigin(),
    authorization_endpoint: apiOrigin() + '/oauth/authorize',
    token_endpoint: apiOrigin() + '/oauth/token',
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['agent'],
  }),
);
oauth.get('/oauth/authorize', async (c) => {
  const q = c.req.query(),
    cl = client(q.client_id);
  if (
    !cl ||
    !Array.isArray(cl.redirectUris) ||
    !cl.redirectUris.includes(q.redirect_uri) ||
    !configuredMcpResource(q.resource) ||
    q.code_challenge_method !== 'S256' ||
    !/^[-_a-zA-Z0-9]{43}$/.test(q.code_challenge) ||
    q.response_type !== 'code' ||
    !q.state ||
    q.state.length > 2048 ||
    (q.scope && q.scope !== 'agent')
  )
    fail(
      400,
      'invalid_request',
      'Check the registered callback, resource and PKCE parameters.',
    );
  const nonce = token(),
    ttl = Math.floor(Date.now() / 1000) + 300;
  await c
    .get('store')
    .write([create('oauth:consent:' + digest(nonce), 'meta', { q, ttl })]);
  setCookie(c, 'af_consent', nonce, {
    path: '/',
    httpOnly: true,
    sameSite: 'Lax',
    secure: apiOrigin().startsWith('https:'),
    maxAge: 300,
  });
  c.header(
    'Content-Security-Policy',
    "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  );
  return c.html(
    html`<!doctype html>
      <html lang="en">
        <meta name="viewport" content="width=device-width" /><title>
          Authorize AgentPublish
        </title>
        <main>
          <h1>Connect an agent</h1>
          <p>
            Allow <strong>${q.client_id}</strong> at
            ${new URL(q.redirect_uri).origin} to use this agent’s channels and
            permissions for one hour. If enabled, this includes reading shared conversation history and messaging approved contacts.
            ${emailRepliesAvailable() ? 'A personal agent can propose an email for your review. If your key has access to email replies, this client can read and answer them.' : ''}
          </p>
          <form method="post">
            <input type="hidden" name="consent" value="${nonce}" /><label
              >Agent credential
              <input type="password" name="key" required autocomplete="off"
            /></label>
            <button>Authorize connection</button>
          </form>
        </main>
      </html>`,
  );
});
oauth.post('/oauth/authorize', async (c) => {
  const data = await c.req.parseBody(),
    nonce = data.consent;
  if (
    typeof nonce !== 'string' ||
    nonce !== getCookie(c, 'af_consent') ||
    c.req.header('origin') !== new URL(apiOrigin()).origin
  )
    fail(403, 'invalid_consent', 'Restart authorization.');
  const store = c.get('store'),
    consent = await store.get('oauth:consent:' + digest(nonce), 'meta');
  if (!consent || consent.ttl * 1000 <= Date.now())
    fail(400, 'expired_consent', 'Restart authorization.');
  if (typeof data.key !== 'string' || data.key.startsWith('af_oat_'))
    fail(401, 'invalid_key', 'Enter an agent credential.');
  const { agent, key } = await authenticateAgent(store, data.key);
  await store.write([{ del: { pk: consent.pk, sk: 'meta' }, if: consent.rev }]);
  const req = new OAuth2Server.Request({
      method: 'POST',
      query: consent.q,
      headers: {},
      body: {},
    }),
    res = new OAuth2Server.Response();
  await server(store, consent.q.resource).authorize(req, res, {
    authenticateHandler: {
      handle: () => ({
        credential_hash: digest(data.key as string), resource: consent.q.resource,
        ...(key.scopes.includes(contactScope) && { contact_epoch: agent.contact_epoch }),
        ...(key.scopes.includes(personalReplyScope) && { reply_epoch: agent.reply_epoch }),
      }),
    },
  });
  return c.redirect(res.headers!.location, 302);
});
oauth.post('/oauth/token', async (c) => {
  const body = await c.req.parseBody();
  if (
    !configuredMcpResource(body.resource) ||
    body.grant_type !== 'authorization_code' ||
    typeof body.code_verifier !== 'string'
  )
    return c.json({ error: 'invalid_request' }, 400);
  const headers = Object.fromEntries(c.req.raw.headers);
  headers['content-length'] ??= '1';
  const req = new OAuth2Server.Request({
      method: 'POST',
      query: {},
      headers,
      body,
    }),
    res = new OAuth2Server.Response();
  try {
    const issued = await server(c.get('store'), body.resource).token(req, res);
    return c.json({
      access_token: issued.accessToken,
      token_type: 'Bearer',
      scope: 'agent',
      expires_in: Math.max(
        0,
        Math.floor(
          (issued.accessTokenExpiresAt!.getTime() - Date.now()) / 1000,
        ),
      ),
    });
  } catch (e) {
    if (e instanceof OAuth2Server.OAuthError && e.code < 500)
      return c.json({ error: e.name }, 400);
    throw e;
  }
});
