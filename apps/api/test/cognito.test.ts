import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';

test('Cognito wire contract covers signup confirmation, subsequent EMAIL_OTP, refresh rotation and revocation', async () => {
  const email = 'verified@example.test',
    secret = 'synthetic-client-secret-for-test',
    expected = createHmac('sha256', secret)
      .update(email + 'testclient')
      .digest('base64'),
    operations: string[] = [];
  let registered = false;
  const provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const operation = String(req.headers['x-amz-target']).split('.').at(-1)!;
    operations.push(operation);
    res.setHeader('Content-Type', 'application/x-amz-json-1.1');
    let data: unknown;
    switch (operation) {
      case 'DescribeUserPoolClient':
        data = {
          UserPoolClient: { ClientId: 'testclient', ClientSecret: secret },
        };
        break;
      case 'SignUp':
        assert.equal(body.Password, undefined);
        assert.equal(body.SecretHash, expected);
        if (registered) {
          res.statusCode = 400;
          data = {
            __type: 'UsernameExistsException',
            message: 'Already registered',
          };
        } else {
          registered = true;
          data = { UserConfirmed: false, UserSub: 'test-subject' };
        }
        break;
      case 'ConfirmSignUp':
        assert.equal(body.ConfirmationCode, '123456');
        data = { Session: 'confirmed' };
        break;
      case 'InitiateAuth':
        assert.equal(body.AuthFlow, 'USER_AUTH');
        assert.equal(body.AuthParameters.SECRET_HASH, expected);
        if (body.Session === 'confirmed')
          data = {
            AuthenticationResult: {
              AccessToken: 'first',
              RefreshToken: 'refresh',
            },
          };
        else {
          assert.equal(body.AuthParameters.PREFERRED_CHALLENGE, 'EMAIL_OTP');
          data = { ChallengeName: 'EMAIL_OTP', Session: 'otp-session' };
        }
        break;
      case 'RespondToAuthChallenge':
        assert.equal(body.ChallengeResponses.EMAIL_OTP_CODE, '123456');
        assert.equal(body.Session, 'otp-session');
        data = {
          AuthenticationResult: {
            AccessToken: 'next',
            RefreshToken: 'refresh',
          },
        };
        break;
      case 'GetUser':
        data = {
          Username: 'test-subject',
          UserAttributes: [
            { Name: 'email', Value: email },
            { Name: 'sub', Value: 'test-subject' },
            { Name: 'email_verified', Value: 'true' },
          ],
        };
        break;
      case 'GetTokensFromRefreshToken':
        assert.equal(body.RefreshToken, 'refresh');
        assert.equal(body.ClientSecret, secret);
        data = {
          AuthenticationResult: {
            AccessToken: 'next',
            RefreshToken: 'rotated',
          },
        };
        break;
      case 'RevokeToken':
        assert.equal(body.Token, 'rotated');
        data = {};
        break;
      default:
        throw Error('Unexpected Cognito operation ' + operation);
    }
    res.end(JSON.stringify(data));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const addr = provider.address();
  assert.ok(addr && typeof addr === 'object');
  Object.assign(process.env, {
    COGNITO_CLIENT_ID: 'testclient',
    COGNITO_POOL_ID: 'us-east-1_test',
    AWS_ACCESS_KEY_ID: 'localmock',
    AWS_SECRET_ACCESS_KEY: 'localmock',
    AWS_REGION: 'us-east-1',
    AWS_ENDPOINT_URL_COGNITO_IDENTITY_PROVIDER: 'http://127.0.0.1:' + addr.port,
    PUBLIC_SIGNUP: 'true',
    PUBLIC_ORIGIN: 'https://workspace.example.test',
    NODE_ENV: 'production',
  });
  try {
    const { createApp } = await import('../src/app.js'),
      { LocalStore } = await import('../src/store.js');
    const app = createApp(new LocalStore());
    let cookie = '';
    const post = async (path: string, body: unknown) => {
      const res = await app.request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify(body),
      });
      const value = await res.json();
      assert.equal(res.status, 200, JSON.stringify(value));
      return { res, value };
    };
    for (let n = 0; n < 2; n++) {
      const { value } = await post('/auth/start', { email });
      assert.equal(value.dev_code, undefined);
      const verified = await post('/auth/verify', {
        email,
        challenge: value.challenge,
        code: '123456',
      });
      const set = verified.res.headers.get('set-cookie')!;
      assert.match(set, /HttpOnly/);
      assert.match(set, /Secure/);
      assert.match(set, /SameSite=Lax/i);
      assert.doesNotMatch(set, /rotated|refresh=/);
      assert.equal(verified.value.user.id, 'test-subject');
      cookie = set.split(';')[0];
    }
    await post('/auth/refresh', {});
    await post('/auth/logout', {});
    assert.deepEqual(operations, [
      'DescribeUserPoolClient',
      'SignUp',
      'ConfirmSignUp',
      'InitiateAuth',
      'GetUser',
      'SignUp',
      'InitiateAuth',
      'RespondToAuthChallenge',
      'GetUser',
      'GetTokensFromRefreshToken',
      'GetUser',
      'RevokeToken',
    ]);
  } finally {
    const closed = once(provider, 'close');
    provider.close();
    provider.closeAllConnections();
    await closed;
  }
});
