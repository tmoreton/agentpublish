import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';

test('Cognito provisions a verified passwordless subject after mailbox approval and preserves existing identities', async (t) => {
  const email = 'approved@example.test', subject = 'test-cognito-subject';
  let present = false, enabled = true, claimEmail = email, racingSignup = false;
  const creates: Record<string, unknown>[] = [];
  const provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const data = JSON.parse(Buffer.concat(chunks).toString());
    const operation = String(req.headers['x-amz-target']).split('.').at(-1);
    res.setHeader('Content-Type', 'application/x-amz-json-1.1');
    assert.equal(data.Username, email);
    assert.equal(data.UserPoolId, 'us-east-1_connectiontest');
    if (operation === 'AdminCreateUser') {
      creates.push(data);
      present = true;
      if (racingSignup) {
        res.statusCode = 400;
        res.end(JSON.stringify({ __type: 'UsernameExistsException' }));
      } else res.end('{}');
    } else if (operation === 'AdminGetUser') {
      if (!present) {
        res.statusCode = 400;
        res.end(JSON.stringify({ __type: 'UserNotFoundException' }));
      } else res.end(JSON.stringify({
        Enabled: enabled, UserStatus: racingSignup ? 'UNCONFIRMED' : 'CONFIRMED',
        UserAttributes: [{ Name: 'sub', Value: subject }, { Name: 'email', Value: claimEmail },
          { Name: 'email_verified', Value: racingSignup ? 'false' : 'true' }],
      }));
    } else throw Error('Unexpected identity operation ' + operation);
  });
  provider.listen(0, '127.0.0.1'); await once(provider, 'listening');
  t.after(async () => {
    const closed = once(provider, 'close');
    provider.close(); provider.closeAllConnections(); await closed;
  });
  const addr = provider.address();
  assert.ok(addr && typeof addr === 'object');
  Object.assign(process.env, {
    COGNITO_CLIENT_ID: 'client', COGNITO_POOL_ID: 'us-east-1_connectiontest',
    AWS_ACCESS_KEY_ID: 'mock', AWS_SECRET_ACCESS_KEY: 'mock', AWS_REGION: 'us-east-1',
    AWS_ENDPOINT_URL_COGNITO_IDENTITY_PROVIDER: 'http://127.0.0.1:' + addr.port,
  });
  const { identityForApprovedEmail } = await import('../src/auth-provider.js');
  await assert.rejects(identityForApprovedEmail(email, 'previously-bound'), { code: 'identity_changed' });
  assert.equal(creates.length, 0);
  assert.deepEqual(await identityForApprovedEmail(email), { email, id: subject });
  assert.deepEqual(creates[0], {
    UserPoolId: 'us-east-1_connectiontest', Username: email, MessageAction: 'SUPPRESS',
    ForceAliasCreation: false,
    UserAttributes: [{ Name: 'email', Value: email }, { Name: 'email_verified', Value: 'true' }],
  });
  assert.deepEqual(await identityForApprovedEmail(email, subject), { email, id: subject });
  await assert.rejects(identityForApprovedEmail(email, 'other-sub'), { code: 'identity_changed' });
  enabled = false;
  await assert.rejects(identityForApprovedEmail(email), { code: 'identity_changed' });
  enabled = true; claimEmail = 'other@example.test';
  await assert.rejects(identityForApprovedEmail(email), { code: 'identity_changed' });
  assert.equal(creates.length, 1);
  present = false; claimEmail = email; racingSignup = true;
  await assert.rejects(identityForApprovedEmail(email), {
    code: 'identity_unconfirmed', message: /enter the emailed code in its sign-in window/,
  });
  assert.equal(creates.length, 2);
});
