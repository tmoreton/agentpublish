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
const [pool] = props('AWS::Cognito::UserPool');
assert.equal(pool.UserPoolTier, 'ESSENTIALS');
assert.deepEqual(pool.Policies.SignInPolicy.AllowedFirstAuthFactors, ['PASSWORD', 'EMAIL_OTP']);
const functions = props('AWS::Lambda::Function');
assert.equal(functions.length, 2);
assert.ok(functions.every((f) => f.Runtime === 'nodejs24.x' && f.ReservedConcurrentExecutions > 0));
const consumer = functions.find((f) => f.Environment.Variables.QUEUE_URL);
assert.ok(consumer);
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
assert.equal(props('AWS::Events::Rule').length, 1);
assert.ok(props('AWS::CloudWatch::Alarm').length >= 4);
console.log('Validated generated serverless stack resources and isolation settings.');
