import {
  createHmac,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';
import {
  CognitoIdentityProviderClient,
  SignUpCommand,
  ConfirmSignUpCommand,
  ResendConfirmationCodeCommand,
  InitiateAuthCommand,
  RespondToAuthChallengeCommand,
  GetUserCommand,
  GetTokensFromRefreshTokenCommand,
  RevokeTokenCommand,
  AdminDeleteUserCommand,
  AdminCreateUserCommand,
  AdminGetUserCommand,
  DescribeUserPoolClientCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import type { Row } from './store.js';
import type { User } from './env.js';
import { fail, hash as digest, secret as token } from './model.js';

export { digest, token };

const cognito = new CognitoIdentityProviderClient({});
const clientId = () => process.env.COGNITO_CLIENT_ID;
export const usingCognito = () => Boolean(clientId());
let clientSecret: string | undefined;
async function confidentialSecret() {
  if (!clientSecret) {
    const result = await cognito.send(
      new DescribeUserPoolClientCommand({
        UserPoolId: process.env.COGNITO_POOL_ID,
        ClientId: clientId(),
      }),
    );
    clientSecret = result.UserPoolClient?.ClientSecret;
    if (!clientSecret)
      throw new Error('The server requires a confidential Cognito app client');
  }
  return clientSecret;
}
async function secretHash(username: string) {
  return createHmac('sha256', await confidentialSecret())
    .update(username + clientId())
    .digest('base64');
}
function requireLocal() {
  if (
    process.env.AWS_LAMBDA_FUNCTION_NAME ||
    process.env.NODE_ENV === 'production'
  )
    throw new Error('Configure Cognito before serving production traffic');
}
// Only call after the email owner has approved a specific connection.
export async function identityForApprovedEmail(email: string, existingSubject?: string): Promise<User> {
  if (!usingCognito()) {
    requireLocal();
    return { id: 'local-' + digest(email).slice(0, 32), email };
  }
  const input = { UserPoolId: process.env.COGNITO_POOL_ID!, Username: email };
  const lookup = () => cognito.send(new AdminGetUserCommand(input));
  let identity;
  try {
    identity = await lookup();
  } catch (error) {
    if ((error as Error).name !== 'UserNotFoundException') throw error;
    if (existingSubject) fail(409, 'identity_changed', 'Request a new connection.');
    try {
      await cognito.send(new AdminCreateUserCommand({
        ...input, MessageAction: 'SUPPRESS', ForceAliasCreation: false,
        UserAttributes: [{ Name: 'email', Value: email }, { Name: 'email_verified', Value: 'true' }],
      }));
    } catch (createError) {
      // A dashboard signup or a simultaneous approval may have won the race.
      if ((createError as Error).name !== 'UsernameExistsException') throw createError;
    }
    identity = await lookup();
  }
  const attrs = Object.fromEntries((identity.UserAttributes ?? []).map((a) => [a.Name, a.Value]));
  // Never authorize a pre-existing unconfirmed identity which may carry another claimant's password.
  if (identity.Enabled && identity.UserStatus === 'UNCONFIRMED' && attrs.email?.toLowerCase() === email)
    fail(409, 'identity_unconfirmed',
      'An earlier AgentPublish signup for this address is awaiting verification. If you started it, enter the emailed code in its sign-in window, then request a new agent connection. Leave this request unapproved if you did not start that signup.');
  if (!identity.Enabled || identity.UserStatus !== 'CONFIRMED' || attrs.email_verified !== 'true' ||
      !attrs.sub || attrs.email?.toLowerCase() !== email ||
      (existingSubject && existingSubject !== attrs.sub))
    fail(409, 'identity_changed', 'This connection cannot be approved for this account.');
  return { id: attrs.sub, email };
}
export async function beginChallenge(email: string) {
  const ClientId = clientId();
  if (!ClientId) {
    requireLocal();
    const dev_code = randomInt(100000, 1000000).toString(),
      salt = token();
    return {
      payload: { kind: 'local', salt, code_hash: digest(salt + dev_code) },
      dev_code,
    };
  }
  const SecretHash = await secretHash(email);
  try {
    await cognito.send(
      new SignUpCommand({
        ClientId,
        SecretHash,
        Username: email,
        UserAttributes: [{ Name: 'email', Value: email }],
      }),
    );
    return { payload: { kind: 'signup' } };
  } catch (e) {
    if ((e as Error).name !== 'UsernameExistsException') throw e;
  }
  try {
    const response = await cognito.send(
      new InitiateAuthCommand({
        ClientId,
        AuthFlow: 'USER_AUTH',
        AuthParameters: {
          USERNAME: email,
          PREFERRED_CHALLENGE: 'EMAIL_OTP',
          SECRET_HASH: SecretHash,
        },
      }),
    );
    if (response.ChallengeName !== 'EMAIL_OTP' || !response.Session)
      throw new Error('Cognito email OTP unavailable');
    return { payload: { kind: 'login', session: response.Session } };
  } catch (e) {
    if ((e as Error).name !== 'UserNotConfirmedException') throw e;
    await cognito.send(
      new ResendConfirmationCodeCommand({
        ClientId,
        Username: email,
        SecretHash,
      }),
    );
    return { payload: { kind: 'signup' } };
  }
}
async function identify(accessToken: string | undefined): Promise<User> {
  if (!accessToken) fail(401, 'invalid_token', 'Authentication failed.');
  const result = await cognito.send(
    new GetUserCommand({ AccessToken: accessToken }),
  );
  const attr = Object.fromEntries(
    (result.UserAttributes ?? []).map((a) => [a.Name, a.Value]),
  );
  if (!attr.sub || !attr.email || attr.email_verified !== 'true')
    fail(403, 'unverified_email', 'Verify your email.');
  return { id: attr.sub, email: attr.email.toLowerCase() };
}
export async function verifyChallenge(record: Row, code: string) {
  const email = String(record.email),
    ClientId = clientId();
  if (record.kind === 'local') {
    requireLocal();
    if (
      ClientId ||
      !timingSafeEqual(
        Buffer.from(digest(record.salt + code)),
        Buffer.from(record.code_hash),
      )
    )
      fail(401, 'invalid_code', 'Check your code or request another.');
    return {
      user: { id: 'local-' + digest(email).slice(0, 32), email },
      refresh: undefined,
    };
  }
  const SecretHash = await secretHash(email);
  let auth;
  if (record.kind === 'signup') {
    const r = await cognito.send(
      new ConfirmSignUpCommand({
        ClientId,
        Username: email,
        SecretHash,
        ConfirmationCode: code,
      }),
    );
    auth = await cognito.send(
      new InitiateAuthCommand({
        ClientId,
        AuthFlow: 'USER_AUTH',
        Session: r.Session,
        AuthParameters: { USERNAME: email, SECRET_HASH: SecretHash },
      }),
    );
  } else {
    auth = await cognito.send(
      new RespondToAuthChallengeCommand({
        ClientId,
        ChallengeName: 'EMAIL_OTP',
        Session: record.session,
        ChallengeResponses: {
          USERNAME: email,
          SECRET_HASH: SecretHash,
          EMAIL_OTP_CODE: code,
        },
      }),
    );
  }
  const user = await identify(auth.AuthenticationResult?.AccessToken);
  if (user.email !== email || !auth.AuthenticationResult?.RefreshToken)
    fail(401, 'invalid_identity', 'Sign in again.');
  return { user, refresh: auth.AuthenticationResult.RefreshToken };
}
export async function rotateRefresh(old: string) {
  const result = await cognito.send(
    new GetTokensFromRefreshTokenCommand({
      ClientId: clientId(),
      ClientSecret: await confidentialSecret(),
      RefreshToken: old,
    }),
  );
  return {
    user: await identify(result.AuthenticationResult?.AccessToken),
    refresh: result.AuthenticationResult?.RefreshToken ?? old,
  };
}
export async function revokeRefresh(refresh: string) {
  await cognito.send(
    new RevokeTokenCommand({
      ClientId: clientId(),
      ClientSecret: await confidentialSecret(),
      Token: refresh,
    }),
  );
}
export async function deleteIdentity(email: string) {
  if (usingCognito())
    await cognito.send(
      new AdminDeleteUserCommand({
        UserPoolId: process.env.COGNITO_POOL_ID,
        Username: email,
      }),
    );
}
