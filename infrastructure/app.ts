import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { formatCodeEmail, mailFrom } from '../apps/api/src/email-frame.js';
import { configureEmailReplies } from './email-replies.js';
import {
  App,
  Stack,
  CfnOutput,
  CliCredentialsStackSynthesizer,
  Duration,
  RemovalPolicy,
  Tags,
  ArnFormat,
  aws_certificatemanager as acm,
  aws_amplify as amplify,
  aws_apigatewayv2 as gateway,
  aws_apigatewayv2_integrations as integrations,
  aws_budgets as budgets,
  aws_cloudwatch as cw,
  aws_cloudwatch_actions as actions,
  aws_cognito as cognito,
  aws_dynamodb as db,
  aws_events as events,
  aws_events_targets as targets,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_lambda_nodejs as node,
  aws_lambda_event_sources as sources,
  aws_logs as logs,
  aws_s3 as s3,
  aws_ses as ses,
  aws_sns as sns,
  aws_sns_subscriptions as subscriptions,
  aws_sqs as sqs,
} from 'aws-cdk-lib';

const app = new App();
const context = (key: string, fallback = '') => String(app.node.tryGetContext(key) ?? fallback);
const stage = context('stage', 'dev');
if (!['dev', 'prod'].includes(stage)) throw new Error('stage must be dev or prod');
const prod = stage === 'prod';
const githubDeploy = prod && context('githubDeploy') === 'true';
const stack = new Stack(app, `AgentPublish-${stage}`, {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: context('region') || process.env.CDK_DEFAULT_REGION },
  // The production workflow has its own narrowly scoped credentials. Do
  // not assume the account-wide CDK bootstrap roles from GitHub.
  synthesizer: githubDeploy
    ? new CliCredentialsStackSynthesizer({ bucketPrefix: 'agentpublish/prod/' })
    : undefined,
  terminationProtection: prod,
});
Tags.of(stack).add('Application', 'AgentPublish');
Tags.of(stack).add('Environment', stage);

const table = new db.Table(stack, 'Records', {
  partitionKey: { name: 'pk', type: db.AttributeType.STRING },
  sortKey: { name: 'sk', type: db.AttributeType.STRING },
  billingMode: db.BillingMode.PAY_PER_REQUEST,
  timeToLiveAttribute: 'ttl',
  pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: prod },
  stream: db.StreamViewType.KEYS_ONLY,
  removalPolicy: RemovalPolicy.RETAIN,
});
const files = new s3.Bucket(stack, 'Attachments', {
  blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
  encryption: s3.BucketEncryption.S3_MANAGED,
  enforceSSL: true,
  removalPolicy: RemovalPolicy.RETAIN,
  objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
  lifecycleRules: [
    { abortIncompleteMultipartUploadAfter: Duration.days(1) },
    { prefix: 'staging/', expiration: Duration.days(1) },
  ],
});
const api = new gateway.HttpApi(stack, 'HttpApi', { createDefaultStage: true });
const apiStage = api.defaultStage!.node.defaultChild as gateway.CfnStage;
apiStage.defaultRouteSettings = { throttlingRateLimit: 100, throttlingBurstLimit: 200 };
const webDomain = context('webDomain'),
  apiDomain = context('apiDomain');
// The hosted public site uses gtag.js directly. Keep previews and other
// installations first-party by default and omit Ads and Tag Manager containers.
const analytics = prod && context('googleAnalytics') === 'true';
const analyticsScript = analytics ? ' https://www.googletagmanager.com/gtag/js' : '';
const analyticsConnections = analytics
  ? ' https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com'
  : '';
const site = new amplify.CfnApp(stack, 'Site', {
  name: `AgentPublish-${stage}`,
  platform: 'WEB',
  cacheConfig: { type: 'AMPLIFY_MANAGED' },
  customRules: [
    ...(webDomain ? [{ source: `https://www.${webDomain}`, target: `https://${webDomain}`, status: '301' }] : []),
    // Preserve the transport path so its OAuth audience matches the URL used by the client.
    { source: '/api/mcp', target: `${api.apiEndpoint}/api/mcp`, status: '200' },
    { source: '/.well-known/oauth-protected-resource/api/mcp', target: `${api.apiEndpoint}/.well-known/oauth-protected-resource/api/mcp`, status: '200' },
    { source: '/api/<*>', target: `${api.apiEndpoint}/<*>`, status: '200' },
  ],
  customHeaders: `customHeaders:
  - pattern: '/api/**'
    headers:
      - key: Cache-Control
        value: private, no-store
  - pattern: '**/*'
    headers:
      - key: X-Content-Type-Options
        value: nosniff
      - key: Referrer-Policy
        value: no-referrer
      - key: X-Frame-Options
        value: DENY
      - key: Content-Security-Policy
        value: "default-src 'self'; script-src 'self' 'unsafe-inline'${analyticsScript}; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self'; connect-src 'self' https://*.amazonaws.com${analyticsConnections}; worker-src 'self'; form-action 'self'; base-uri 'self'; frame-ancestors 'none'; object-src 'none'"
`,
});
new amplify.CfnBranch(stack, 'WebRelease', {
  appId: site.attrAppId,
  branchName: stage,
  enableAutoBuild: false,
});
const origin = webDomain ? 'https://' + webDomain : `https://${stage}.${site.attrDefaultDomain}`;
const apiUrl = apiDomain ? 'https://' + apiDomain : api.apiEndpoint;
const webMcpUrl = origin + '/api/mcp';
if (webDomain) {
  const domain = new amplify.CfnDomain(stack, 'WebDomain', {
    appId: site.attrAppId,
    domainName: webDomain,
    subDomainSettings: [{ branchName: stage, prefix: '' }, { branchName: stage, prefix: 'www' }],
  });
  domain.node.addDependency(stack.node.findChild('WebRelease'));
  new CfnOutput(stack, 'SiteVerificationDns', { value: domain.attrCertificateRecord });
}
if (apiDomain) {
  const arn = context('apiCertificateArn');
  if (!arn) throw new Error('apiDomain requires a same-region apiCertificateArn that covers it.');
  const domain = new gateway.DomainName(stack, 'ApiDomain', {
    domainName: apiDomain,
    certificate: acm.Certificate.fromCertificateArn(stack, 'ApiCertificate', arn),
  });
  new gateway.ApiMapping(stack, 'ApiDomainMapping', { api, domainName: domain, stage: api.defaultStage });
  new CfnOutput(stack, 'ApiDnsTarget', { value: domain.regionalDomainName });
}
files.addCorsRule({
  allowedOrigins: [origin],
  allowedMethods: [s3.HttpMethods.GET, s3.HttpMethods.POST, s3.HttpMethods.PUT],
  allowedHeaders: ['*'],
});
const sender = context('sender');
const senderName = context('senderName');
const emailMode = context('emailMode', 'simulator');
if (!['simulator', 'live'].includes(emailMode)) throw new Error('emailMode must be simulator or live');
const identity = context('senderIdentity', sender);
const emailReplies = context('emailReplies') === 'true';
if (emailReplies && (emailMode !== 'live' || !sender.trim() || !identity.trim()))
  throw new Error('emailReplies=true requires emailMode=live and a verified SES sender.');
const identityArn = stack.formatArn({
  service: 'ses',
  resource: 'identity',
  resourceName: identity,
  arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
});
const verificationMail = formatCodeEmail('{####}');
const brandedSignInEmails = context('brandedSignInEmails') === 'true';
if (brandedSignInEmails && (!sender.trim() || !identity.trim()))
  throw new Error('brandedSignInEmails=true requires an SES sender and identity.');
const pool = new cognito.CfnUserPool(stack, 'Users', {
  userPoolTier: 'ESSENTIALS',
  usernameAttributes: ['email'],
  autoVerifiedAttributes: ['email'],
  usernameConfiguration: { caseSensitive: false },
  // Cognito ignores the passwordless email template with MFA off. Optional
  // enables the template without requiring enrollment or a second challenge.
  mfaConfiguration: brandedSignInEmails ? 'OPTIONAL' : 'OFF',
  ...(brandedSignInEmails && { enabledMfas: ['EMAIL_OTP'] }),
  policies: { signInPolicy: { allowedFirstAuthFactors: ['PASSWORD', 'EMAIL_OTP'] } },
  ...(identity && sender ? {
    verificationMessageTemplate: {
      defaultEmailOption: 'CONFIRM_WITH_CODE',
      emailMessage: verificationMail.html,
      emailSubject: verificationMail.subject,
    },
    emailAuthenticationMessage: verificationMail.html,
    emailAuthenticationSubject: verificationMail.subject,
  } : {}),
  emailConfiguration:
    identity && sender
      ? { emailSendingAccount: 'DEVELOPER', from: mailFrom(sender, senderName), sourceArn: identityArn }
      : undefined,
});
pool.applyRemovalPolicy(RemovalPolicy.RETAIN);
const trustedDevices = context('trustedDevices', 'false') === 'true';
const client = new cognito.CfnUserPoolClient(stack, 'WebClient', {
  userPoolId: pool.ref,
  generateSecret: true,
  explicitAuthFlows: ['ALLOW_USER_AUTH'],
  enableTokenRevocation: true,
  preventUserExistenceErrors: 'ENABLED',
  accessTokenValidity: 1,
  idTokenValidity: 1,
  refreshTokenValidity: trustedDevices ? 90 : 30,
  ...(trustedDevices && { authSessionValidity: 10 }),
  tokenValidityUnits: { accessToken: 'hours', idToken: 'hours', refreshToken: 'days' },
  refreshTokenRotation: { feature: 'ENABLED', retryGracePeriodSeconds: 10 },
});
const dead = new sqs.Queue(stack, 'DeadLetters', { retentionPeriod: Duration.days(14), enforceSSL: true });
const queue = new sqs.Queue(stack, 'DeliveryJobs', {
  visibilityTimeout: Duration.minutes(7),
  retentionPeriod: Duration.days(7),
  enforceSSL: true,
  deadLetterQueue: { queue: dead, maxReceiveCount: 8 },
});
const config = new ses.CfnConfigurationSet(stack, 'MailConfiguration', { name: `agentpublish-${stage}` });
const repliesConfig = emailReplies
  ? new ses.CfnConfigurationSet(stack, 'ReplyMailConfiguration', { name: `agentpublish-${stage}-replies` })
  : undefined;
function configurationArn(set: ses.CfnConfigurationSet) {
  return stack.formatArn({
    service: 'ses',
    resource: 'configuration-set',
    resourceName: set.ref,
    arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
  });
}
const mailArns = [configurationArn(config)];
if (repliesConfig) mailArns.push(configurationArn(repliesConfig));
const feedback = new sns.Topic(stack, 'MailFeedback', { enforceSSL: true });
const feedbackGrant = feedback.addToResourcePolicy(
  new iam.PolicyStatement({
    principals: [new iam.ServicePrincipal('ses.amazonaws.com')],
    actions: ['sns:Publish'],
    resources: [feedback.topicArn],
    conditions: {
      StringEquals: { 'AWS:SourceAccount': stack.account },
      ArnEquals: { 'AWS:SourceArn': repliesConfig ? mailArns : mailArns[0] },
    },
  }),
);
function configureFeedback(set: ses.CfnConfigurationSet, id: string) {
  const events = new ses.CfnConfigurationSetEventDestination(stack, id, {
    configurationSetName: set.ref,
    eventDestination: {
      name: 'feedback',
      enabled: true,
      matchingEventTypes: ['DELIVERY', 'BOUNCE', 'COMPLAINT', 'REJECT'],
      snsDestination: { topicArn: feedback.topicArn },
    },
  });
  if (feedbackGrant.policyDependable) events.node.addDependency(feedbackGrant.policyDependable);
  return events;
}
configureFeedback(config, 'FeedbackEvents');
const common = {
  TABLE_NAME: table.tableName,
  PUBLIC_ORIGIN: origin,
  MONTHLY_EMAIL_LIMIT: context('monthlyEmailLimit', '3000'),
  ...(emailReplies ? { EMAIL_REPLIES: 'true' } : {}),
};
const root = fileURLToPath(new URL('../', import.meta.url));
function fn(
  id: string,
  entry: string,
  environment: Record<string, string>,
  concurrency: number,
  timeout: number,
) {
  return new node.NodejsFunction(stack, id, {
    entry: `${root}apps/api/src/${entry}.ts`,
    handler: 'handler',
    runtime: lambda.Runtime.NODEJS_24_X,
    architecture: lambda.Architecture.ARM_64,
    memorySize: 512,
    timeout: Duration.seconds(timeout),
    bundling: { minify: true, externalModules: [], target: 'node24' },
    depsLockFilePath: `${root}pnpm-lock.yaml`,
    reservedConcurrentExecutions: concurrency,
    environment: { ...common, ...environment },
    logGroup: new logs.LogGroup(stack, `${id}Logs`, {
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: RemovalPolicy.RETAIN,
    }),
  });
}
const apiFn = fn(
  'Api',
  'lambda',
  {
    COGNITO_POOL_ID: pool.ref,
    COGNITO_CLIENT_ID: client.ref,
    ...(trustedDevices && { TRUSTED_DEVICES: 'true' }),
    ATTACHMENT_BUCKET: files.bucketName,
    PUBLIC_API_URL: apiUrl,
    PUBLIC_MCP_URL: webMcpUrl,
    OAUTH_CLIENTS: context('oauthClients', '{}'),
    PUBLIC_SIGNUP: context('publicSignup', 'false'),
    PUBLIC_AGENT_ONBOARDING: context('publicAgentOnboarding', 'false'),
    BETA_EMAILS: context('betaEmails'),
    PLATFORM_ADMIN_EMAILS: context('adminEmails'),
    AGENT_LIMIT: context('agentLimit', '5'),
    CHANNEL_LIMIT: context('channelLimit', '10'),
    MONTHLY_POST_LIMIT: context('monthlyPostLimit', '1000'),
    SUBSCRIBER_LIMIT: context('subscriberLimit', '100'),
    ATTACHMENT_BYTE_LIMIT: context('attachmentByteLimit', '1073741824'),
    NODE_ENV: 'production',
  },
  20,
  28,
);
// DynamoDB evaluates the individual operations inside TransactWriteItems.
const recordActions = [
  'dynamodb:GetItem',
  'dynamodb:Query',
  'dynamodb:PutItem',
  'dynamodb:DeleteItem',
  'dynamodb:ConditionCheckItem',
];
apiFn.addToRolePolicy(new iam.PolicyStatement({ actions: recordActions, resources: [table.tableArn] }));
apiFn.addToRolePolicy(
  new iam.PolicyStatement({
    actions: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'],
    resources: [files.arnForObjects('staging/*'), files.arnForObjects('files/*')],
  }),
);
apiFn.addToRolePolicy(
  new iam.PolicyStatement({
    actions: [
      'cognito-idp:AdminDeleteUser', 'cognito-idp:DescribeUserPoolClient',
      'cognito-idp:AdminGetUser', 'cognito-idp:AdminCreateUser',
    ],
    resources: [pool.attrArn],
  }),
);
api.addRoutes({
  path: '/{proxy+}',
  methods: [gateway.HttpMethod.ANY],
  integration: new integrations.HttpLambdaIntegration('ApiProxy', apiFn),
});
const worker = fn(
  'Delivery',
  'delivery-lambda',
  {
    QUEUE_URL: queue.queueUrl,
    SES_FROM: sender,
    ...(senderName && { SES_FROM_NAME: senderName }),
    SES_CONFIG_SET: config.ref,
    ...(repliesConfig ? { SES_REPLIES_CONFIG_SET: repliesConfig.ref } : {}),
    EMAIL_MODE: emailMode,
    NODE_ENV: 'production',
    MONTHLY_AGENT_EMAIL_LIMIT: context('monthlyAgentEmailLimit', '3000'),
  },
  8,
  60,
);
worker.addToRolePolicy(new iam.PolicyStatement({ actions: recordActions, resources: [table.tableArn] }));
queue.grantSendMessages(worker);
if (identity)
  worker.addToRolePolicy(
    new iam.PolicyStatement({
      actions: ['ses:SendEmail', 'ses:SendRawEmail'],
      resources: [identityArn, ...mailArns],
      conditions: { StringEquals: { 'ses:FromAddress': sender } },
    }),
  );
const replyEngine = repliesConfig ? fn('EmailReplies', 'reply-lambda', { NODE_ENV: 'production' }, 4, 30) : undefined;
let threadingErrors: cw.Metric | undefined;
if (repliesConfig && replyEngine) {
  replyEngine.addToRolePolicy(new iam.PolicyStatement({ actions: recordActions, resources: [table.tableArn] }));
  const { threading, setup } = configureEmailReplies(stack, {
    root, sender, identityArn, replyEngine, config: repliesConfig, configArn: configurationArn(repliesConfig),
  });
  threadingErrors = setup.metricErrors();
  const replyFeedback = configureFeedback(repliesConfig, 'ReplyFeedbackEvents');
  worker.node.addDependency(threading, replyFeedback);
  apiFn.node.addDependency(threading, replyFeedback);
}
worker.addEventSource(
  new sources.SqsEventSource(queue, { batchSize: 5, maxConcurrency: 5, reportBatchItemFailures: true }),
);
worker.addEventSource(
  new sources.DynamoEventSource(table, {
    startingPosition: lambda.StartingPosition.TRIM_HORIZON,
    batchSize: 50,
    retryAttempts: 5,
    bisectBatchOnError: true,
    onFailure: new sources.SqsDlq(dead),
    reportBatchItemFailures: true,
    filters: [
      lambda.FilterCriteria.filter({ eventName: ['INSERT'], dynamodb: { Keys: { pk: { S: ['outbox'] } } } }),
    ],
  }),
);
feedback.addSubscription(new subscriptions.LambdaSubscription(worker, { deadLetterQueue: dead }));
new events.Rule(stack, 'Dispatch', {
  schedule: events.Schedule.rate(Duration.minutes(5)),
  targets: [
    new targets.LambdaFunction(worker, {
      event: events.RuleTargetInput.fromObject({ source: 'agentfeed.timer' }),
      deadLetterQueue: dead,
    }),
  ],
});
const ops = new sns.Topic(stack, 'OperationalAlerts', { enforceSSL: true });
const alertEmail = context('alertEmail');
if (alertEmail) ops.addSubscription(new subscriptions.EmailSubscription(alertEmail));

// Operators can extend their own stack using a checkout-local module.
const customization = new URL('./.local/customize-stack.mjs', import.meta.url);
if (githubDeploy) {
  // A hosted build must produce the same budget with or without local extensions.
  const costCenter = stack.stackName;
  const amount = Number(context('budgetUsd'));
  if (!alertEmail || !Number.isFinite(amount) || amount <= 0)
    throw new Error('GitHub deployments require an alertEmail and a positive budgetUsd.');
  Tags.of(stack).add('CostCenter', costCenter);
  new budgets.CfnBudget(stack, 'MonthlyBudget', {
    budget: {
      budgetName: `${costCenter}-monthly`,
      budgetType: 'COST',
      timeUnit: 'MONTHLY',
      budgetLimit: { amount, unit: 'USD' },
      costFilters: { TagKeyValue: [`user:CostCenter$${costCenter}`] },
    },
    notificationsWithSubscribers: [{
      notification: {
        comparisonOperator: 'GREATER_THAN', threshold: 80,
        thresholdType: 'PERCENTAGE', notificationType: 'ACTUAL',
      },
      subscribers: [{ subscriptionType: 'EMAIL', address: alertEmail }],
    }],
  });
} else if (existsSync(customization)) {
  const { default: customizeStack } = await import(customization.href);
  await customizeStack(stack);
}

for (const [id, metric, threshold] of [
  ['FailedDeliveries', dead.metricApproximateNumberOfMessagesVisible(), 1],
  ['QueueDelay', queue.metricApproximateAgeOfOldestMessage(), 900],
  ['ApiErrors', apiFn.metricErrors(), 5],
  ['WorkerErrors', worker.metricErrors(), 5],
  ...(replyEngine ? [['ReplyErrors', replyEngine.metricErrors(), 1] as const] : []),
  ...(threadingErrors ? [['ThreadingErrors', threadingErrors, 1] as const] : []),
] as const) {
  new cw.Alarm(stack, id, {
    metric,
    threshold,
    evaluationPeriods: 1,
    comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
    treatMissingData: cw.TreatMissingData.NOT_BREACHING,
  }).addAlarmAction(new actions.SnsAction(ops));
}
for (const [id, value] of Object.entries({
  PublicOrigin: origin,
  ApiEndpoint: apiUrl,
  McpEndpoint: webMcpUrl,
  AmplifyAppId: site.attrAppId,
  AmplifyBranch: stage,
  UserPoolId: pool.ref,
  ClientId: client.ref,
  TableName: table.tableName,
}))
  new CfnOutput(stack, id, { value });
