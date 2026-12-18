import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const file = process.argv[2];
if (!file) throw new Error('Pass the path to a synthesized stack template.');
const template = JSON.parse(readFileSync(file, 'utf8'));
const resources = Object.values(template.Resources);
const props = (type) => resources.filter((r) => r.Type === type).map((r) => r.Properties);
const [table] = props('AWS::DynamoDB::Table');
assert.equal(table.BillingMode, 'PAY_PER_REQUEST');
assert.equal(table.StreamSpecification.StreamViewType, 'KEYS_ONLY');
assert.equal(table.TimeToLiveSpecification.AttributeName, 'ttl');
const [bucket] = props('AWS::S3::Bucket');
assert.ok(Object.values(bucket.PublicAccessBlockConfiguration).every(Boolean));
assert.ok(
  bucket.LifecycleConfiguration.Rules.some((r) => r.Prefix === 'staging/' && r.ExpirationInDays === 1),
);
const [client] = props('AWS::Cognito::UserPoolClient');
assert.equal(client.GenerateSecret, true);
assert.deepEqual(client.ExplicitAuthFlows, ['ALLOW_USER_AUTH']);
assert.equal(client.RefreshTokenRotation.Feature, 'ENABLED');
const remembered = props('AWS::Lambda::Function').some(fn => fn.Environment?.Variables?.TRUSTED_DEVICES === 'true');
assert.equal(client.RefreshTokenValidity, remembered ? 90 : 30);
assert.equal(client.AuthSessionValidity ?? 3, remembered ? 10 : 3);
const [pool] = props('AWS::Cognito::UserPool');
assert.equal(pool.UserPoolTier, 'ESSENTIALS');
assert.deepEqual(pool.Policies.SignInPolicy.AllowedFirstAuthFactors, ['PASSWORD', 'EMAIL_OTP']);
const branded = process.argv.includes('--branded-sign-in-emails');
assert.equal(pool.MfaConfiguration, branded ? 'OPTIONAL' : 'OFF');
assert.deepEqual(pool.EnabledMfas, branded ? ['EMAIL_OTP'] : undefined);
if (branded) assert.equal(pool.EmailConfiguration?.EmailSendingAccount, 'DEVELOPER');
if (pool.EmailConfiguration?.EmailSendingAccount === 'DEVELOPER') {
  const verification = pool.VerificationMessageTemplate;
  assert.equal(verification.DefaultEmailOption, 'CONFIRM_WITH_CODE');
  assert.equal(verification.EmailSubject, 'Your AgentPublish verification code');
  assert.equal(verification.EmailMessage.split('{####}').length, 2);
  assert.equal(pool.EmailAuthenticationSubject, verification.EmailSubject);
  assert.equal(pool.EmailAuthenticationMessage, verification.EmailMessage);
}
const functions = props('AWS::Lambda::Function');
if (process.argv.includes('--github-deploy')) {
  assert.ok(!template.Parameters?.BootstrapVersion);
  const budget = template.Resources.MonthlyBudget;
  assert.equal(budget?.Type, 'AWS::Budgets::Budget');
  const { Budget, NotificationsWithSubscribers } = budget.Properties;
  assert.equal(Budget.BudgetName, 'AgentPublish-prod-monthly');
  assert.equal(Budget.TimeUnit, 'MONTHLY');
  assert.ok(Budget.BudgetLimit.Amount > 0);
  assert.deepEqual(Budget.CostFilters.TagKeyValue, ['user:CostCenter$AgentPublish-prod']);
  assert.equal(NotificationsWithSubscribers[0].Notification.Threshold, 80);
  assert.ok(NotificationsWithSubscribers[0].Subscribers[0].Address);
  for (const r of [table, bucket, ...functions]) {
    assert.ok(r.Tags.some(t => t.Key === 'CostCenter' && t.Value === 'AgentPublish-prod'));
  }
  for (const fn of functions) assert.match(fn.Code.S3Key, /^agentpublish\/prod\/[a-f0-9]+\.zip$/);
}
const replies = process.argv.includes('--email-replies');
const appFunctions = functions.filter((f) => f.Environment?.Variables.TABLE_NAME);
assert.equal(functions.length, replies ? 5 : 2);
assert.equal(appFunctions.length, replies ? 3 : 2);
assert.ok(appFunctions.every((f) => f.Runtime === 'nodejs24.x' && f.ReservedConcurrentExecutions > 0));
assert.ok(appFunctions.every((f) => f.Environment.Variables.EMAIL_REPLIES === (replies ? 'true' : undefined)));
const consumer = appFunctions.find((f) => f.Environment.Variables.QUEUE_URL);
assert.ok(consumer);
const mail = consumer.Environment.Variables;
if (mail.SES_FROM) {
  assert.doesNotMatch(mail.SES_FROM, /[\s<>]/);
  const from = mail.SES_FROM_NAME ? `${mail.SES_FROM_NAME} <${mail.SES_FROM}>` : mail.SES_FROM;
  assert.equal(pool.EmailConfiguration.From, from);
}
const destinations = props('AWS::SES::ConfigurationSetEventDestination');
assert.equal(destinations.length, replies ? 2 : 1);
assert.equal(props('AWS::SES::ConfigurationSet').length, destinations.length);
assert.deepEqual(destinations.map(d => d.ConfigurationSetName),
  replies ? [mail.SES_CONFIG_SET, mail.SES_REPLIES_CONFIG_SET] : [mail.SES_CONFIG_SET]);
for (const destination of destinations) {
  assert.deepEqual(destination.EventDestination, destinations[0].EventDestination);
  assert.deepEqual(destination.EventDestination.MatchingEventTypes, ['DELIVERY', 'BOUNCE', 'COMPLAINT', 'REJECT']);
}
assert.equal(props('AWS::SES::MailManagerRuleSet').length, replies ? 1 : 0);
assert.equal(props('Custom::EmailThreading').length, replies ? 1 : 0);
assert.equal(props('AWS::SES::MailManagerArchive').length, 0);
assert.equal(props('AWS::SES::MailManagerIngressPoint').length, 0);
if (replies) {
  const [threading] = props('Custom::EmailThreading');
  const { Reply, MessageThreading } = threading;
  assert.equal(mail.EMAIL_MODE, 'live');
  assert.equal(Reply.FromEmailAddress, mail.SES_FROM);
  assert.notDeepEqual(mail.SES_CONFIG_SET, mail.SES_REPLIES_CONFIG_SET);
  assert.deepEqual(Reply.ConfigurationSetName, mail.SES_REPLIES_CONFIG_SET);
  assert.equal(MessageThreading.Status, 'ENABLED');
  assert.deepEqual(MessageThreading.ReplyRuleSetArn, { 'Fn::GetAtt': [threading.RuleSetId['Fn::GetAtt'][0], 'RuleSetArn'] });
  const lookup = arn => template.Resources[arn['Fn::GetAtt'][0]].Properties;
  const checkTags = (resource, tags) => {
    assert.ok(resource.Tags?.length);
    assert.deepEqual(tags, resource.Tags.map(({ Key, Value }) => ({ key: Key, value: Value })));
    if (process.argv.includes('--github-deploy'))
      assert.ok(tags.some(t => t.key === 'CostCenter' && t.value === 'AgentPublish-prod'));
  };
  checkTags(lookup(threading.RuleSetId), threading.RuleSetTags);
  checkTags(template.Resources[Reply.ConfigurationSetName.Ref].Properties, threading.ConfigurationSetTags);
  const [watchId, watch] = Object.entries(template.Resources)
    .find(([, r]) => r.Type === 'AWS::Events::Rule' && r.Properties.EventPattern);
  assert.deepEqual(watch.Properties.EventPattern, {
    source: ['aws.cloudformation'], 'detail-type': ['CloudFormation Stack Status Change'],
    detail: {
      'stack-id': [{ Ref: 'AWS::StackId' }],
      'status-details': { status: ['UPDATE_COMPLETE', 'UPDATE_ROLLBACK_COMPLETE'] },
    },
  });
  assert.equal(watch.Properties.Targets.length, 1);
  const [target] = watch.Properties.Targets;
  assert.deepEqual(JSON.parse(target.Input), { RequestType: 'Reconcile' });
  const setup = lookup(target.Arn);
  assert.ok(setup.Environment.Variables.THREADING_SETTINGS);
  assert.ok(props('AWS::CloudWatch::Alarm').some(a => a.MetricName === 'Errors' && a.AlarmActions?.length &&
    a.Dimensions?.some(d => d.Name === 'FunctionName' && d.Value.Ref === target.Arn['Fn::GetAtt'][0])));
  const grants = props('AWS::Lambda::Permission').filter(p =>
    p.Principal === 'events.amazonaws.com' && p.FunctionName['Fn::GetAtt']?.[0] === target.Arn['Fn::GetAtt'][0]);
  assert.equal(grants.length, 1);
  assert.deepEqual(grants[0].SourceArn, { 'Fn::GetAtt': [watchId, 'Arn'] });
  const engine = lookup(Reply.Engine.Lambda.FunctionArn);
  assert.ok(appFunctions.includes(engine));
  const role = lookup(Reply.RoleArn);
  const [trust] = role.AssumeRolePolicyDocument.Statement;
  assert.equal(trust.Principal.Service, 'ses.amazonaws.com');
  assert.ok(trust.Condition.StringEquals['aws:SourceAccount']);
  assert.deepEqual(trust.Condition.ArnEquals['aws:SourceArn'], MessageThreading.ReplyRuleSetArn);
  const [invoke, send] = role.Policies[0].PolicyDocument.Statement;
  assert.equal(invoke.Action, 'lambda:InvokeFunction');
  assert.deepEqual(invoke.Resource, Reply.Engine.Lambda.FunctionArn);
  assert.deepEqual(send.Action, ['ses:SendEmail', 'ses:SendRawEmail']);
  assert.equal(send.Condition.StringEquals['ses:FromAddress'], mail.SES_FROM);
  const policies = props('AWS::IAM::Policy');
  const statements = fn => policies.filter(p => p.Roles.some(r => r.Ref === fn.Role['Fn::GetAtt'][0]))
    .flatMap(p => p.PolicyDocument.Statement);
  const setupUpdates = policies.flatMap(p => p.PolicyDocument.Statement)
    .filter(s => s.Action === 'ses:UpdateConfigurationSet');
  assert.equal(setupUpdates.length, 1);
  assert.deepEqual(setupUpdates[0].Resource, [send.Resource[1], MessageThreading.ReplyRuleSetArn]);
  const grantsFor = action => statements(setup)
    .filter(s => [s.Action].flat().includes(action)).map(s => s.Resource);
  assert.deepEqual(grantsFor('ses:GetRuleSet'), [MessageThreading.ReplyRuleSetArn]);
  assert.deepEqual(grantsFor('ses:UpdateRuleSet'), [MessageThreading.ReplyRuleSetArn]);
  assert.deepEqual(grantsFor('ses:GetConfigurationSet'), [send.Resource[1]]);
  const engineActions = statements(engine).flatMap(s => s.Action);
  assert.ok(engineActions.includes('dynamodb:PutItem') && engineActions.every(a => a.startsWith('dynamodb:')));
  const workerSend = statements(consumer).find(s => [s.Action].flat().includes('ses:SendEmail'));
  assert.deepEqual(workerSend.Action, ['ses:SendEmail', 'ses:SendRawEmail']);
  assert.equal(workerSend.Condition.StringEquals['ses:FromAddress'], mail.SES_FROM);
  assert.equal(workerSend.Resource.length, 3);
  assert.deepEqual(workerSend.Resource[2], send.Resource[1]);
  const feedback = props('AWS::SNS::TopicPolicy').flatMap(p => p.PolicyDocument.Statement)
    .find(s => s.Principal.Service === 'ses.amazonaws.com');
  assert.deepEqual(feedback.Condition.ArnEquals['AWS:SourceArn'], workerSend.Resource.slice(1));
} else {
  assert.equal(mail.SES_REPLIES_CONFIG_SET, undefined);
}
assert.ok(props('AWS::SQS::Queue').some((q) => q.RedrivePolicy?.maxReceiveCount === 8));
assert.ok(
  props('AWS::Lambda::EventSourceMapping').some((e) =>
    e.FilterCriteria?.Filters.some((f) => f.Pattern.includes('outbox')),
  ),
);
assert.ok(
  props('AWS::Lambda::EventSourceMapping').some((e) =>
    e.FunctionResponseTypes.includes('ReportBatchItemFailures'),
  ),
);
const [site] = props('AWS::Amplify::App');
assert.equal(site.CacheConfig.Type, 'AMPLIFY_MANAGED');
assert.ok(site.CustomHeaders.includes('no-store'));
if (process.argv.includes('--google-analytics')) {
  assert.equal(site.Name, 'AgentPublish-prod');
  assert.match(site.CustomHeaders, /script-src 'self' 'unsafe-inline' https:\/\/www\.googletagmanager\.com\/gtag\/js;/);
  assert.match(site.CustomHeaders, /connect-src [^;]+https:\/\/\*\.google-analytics\.com/);
  assert.doesNotMatch(site.CustomHeaders, /doubleclick|googleadservices|unsafe-eval/);
} else {
  assert.doesNotMatch(site.CustomHeaders, /google-analytics|googletagmanager|analytics\.google/);
}
const rules = site.CustomRules;
const genericProxy = rules.findIndex((r) => r.Source === '/api/<*>' && r.Status === '200');
const mcp = rules.findIndex((r) => r.Source === '/api/mcp' && r.Status === '200');
assert.ok(mcp >= 0 && mcp < genericProxy);
assert.ok(JSON.stringify(rules[mcp].Target).includes('/api/mcp'));
assert.ok(rules.some((r) => r.Source === '/.well-known/oauth-protected-resource/api/mcp' && r.Status === '200'));
const [domain] = props('AWS::Amplify::Domain');
if (domain) {
  assert.deepEqual(domain.SubDomainSettings.map((s) => s.Prefix).sort(), ['', 'www']);
  assert.deepEqual(rules[0], {
    Source: 'https://www.' + domain.DomainName,
    Target: 'https://' + domain.DomainName,
    Status: '301',
  });
} else {
  assert.ok(rules.every((r) => r.Status !== '301'));
}
assert.equal(props('AWS::Events::Rule').length, replies ? 2 : 1);
assert.ok(props('AWS::CloudWatch::Alarm').length >= 4);
console.log('Validated generated serverless stack resources and isolation settings.');
