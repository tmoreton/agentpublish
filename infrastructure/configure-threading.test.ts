import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import {
  GetRuleSetCommand, MailManagerClient, UpdateRuleSetCommand, type Rule,
} from '@aws-sdk/client-mailmanager';
import {
  GetConfigurationSetCommand, SESv2Client, UpdateConfigurationSetCommand, type TrackingOptions,
} from '@aws-sdk/client-sesv2';
import { handler, type ThreadingProperties } from './configure-threading.js';

const properties: ThreadingProperties = {
  RuleSetId: 'rs-example',
  Reply: {
    Engine: { Lambda: { FunctionArn: 'arn:aws:lambda:us-east-1:111122223333:function:receive' } },
    RoleArn: 'arn:aws:iam::111122223333:role/replies',
    FromEmailAddress: 'reports@example.com',
    ConfigurationSetName: 'test-replies',
    ActionFailurePolicy: 'CONTINUE',
  },
  MessageThreading: {
    Status: 'ENABLED',
    ReplyRuleSetArn: 'arn:aws:ses:us-east-1:111122223333:mailmanager-rule-set/rs-example',
    ReplyToLocalPartPrefix: 'reply',
    ReplyToDisplayName: 'AgentPublish',
  },
};
const { RuleSetId, Reply, MessageThreading } = properties;
const rule: Rule = { Name: 'agent-replies', Actions: [{ Reply }] };
const install = { RuleSetId, Rules: [rule] };
const enable = { ConfigurationSetName: Reply.ConfigurationSetName, TrackingOptions: { MessageThreading } };

function fixture(t: TestContext) {
  const previous = process.env.THREADING_SETTINGS;
  process.env.THREADING_SETTINGS = JSON.stringify(properties);
  t.after(() => {
    if (previous === undefined) delete process.env.THREADING_SETTINGS;
    else process.env.THREADING_SETTINGS = previous;
  });
  const writes: unknown[] = [];
  const state = { rules: [] as Rule[], tracking: undefined as TrackingOptions | undefined, staleReads: 0 };
  t.mock.method(MailManagerClient.prototype, 'send', async (cmd: GetRuleSetCommand | UpdateRuleSetCommand) => {
    if (cmd instanceof GetRuleSetCommand) {
      assert.deepEqual(cmd.input, { RuleSetId });
      const stale = state.rules.length && state.staleReads > 0;
      if (stale) state.staleReads--;
      return { RuleSetArn: MessageThreading.ReplyRuleSetArn, Rules: stale ? [] : state.rules };
    }
    assert.ok(cmd instanceof UpdateRuleSetCommand);
    writes.push(cmd.input);
    state.rules = cmd.input.Rules!;
  });
  t.mock.method(SESv2Client.prototype, 'send', async (cmd: GetConfigurationSetCommand | UpdateConfigurationSetCommand) => {
    if (cmd instanceof GetConfigurationSetCommand) {
      assert.deepEqual(cmd.input, { ConfigurationSetName: Reply.ConfigurationSetName });
      return { ConfigurationSetName: Reply.ConfigurationSetName, TrackingOptions: state.tracking };
    }
    assert.ok(cmd instanceof UpdateConfigurationSetCommand);
    writes.push(cmd.input);
    state.tracking = cmd.input.TrackingOptions;
  });
  return { state, writes };
}

test('verify the new rule before enabling threading, retry stale reads and skip redundant writes', async t => {
  const { state, writes } = fixture(t);
  state.staleReads = 1;
  for (const RequestType of ['Create', 'Create', 'Update'] as const) {
    const result = await handler({ RequestType, ResourceProperties: properties });
    assert.equal(result.PhysicalResourceId, Reply.ConfigurationSetName);
    assert.equal(state.staleReads, 0);
  }
  assert.deepEqual(writes, [install, enable]);
});

test('a tag update or completed rollback can empty the native rule list while threading remains enabled', async t => {
  const { state, writes } = fixture(t);
  state.tracking = { MessageThreading };
  await handler({ RequestType: 'Update', ResourceProperties: properties, OldResourceProperties: properties });
  assert.deepEqual(writes.splice(0), [install]);
  state.rules = [];
  await handler({ RequestType: 'Reconcile' });
  assert.deepEqual(writes.splice(0), [install]);
  state.rules = [{ ...rule, Conditions: [], Unless: [], Actions: [{ Reply: { ...Reply, RetryTimeMinutes: 2160 } }] }];
  await handler({ RequestType: 'Reconcile' });
  assert.deepEqual(writes, []);
  state.tracking = undefined;
  await handler({ RequestType: 'Reconcile' });
  assert.deepEqual(writes, [enable]);
});

test('only the previous stack action may be replaced during an update', async t => {
  const { state, writes } = fixture(t);
  state.tracking = { MessageThreading };
  const old = { ...properties, Reply: { ...Reply, FromEmailAddress: 'previous@example.com' } };
  state.rules = [{ ...rule, Actions: [{ Reply: old.Reply }] }];
  await assert.rejects(handler({ RequestType: 'Reconcile' }), /unrecognized/);
  await handler({ RequestType: 'Update', ResourceProperties: properties, OldResourceProperties: old });
  assert.deepEqual(writes, [install]);
});

test('never replace foreign rules, conditions, extra actions or a different linked rule set', async t => {
  const { state, writes } = fixture(t);
  const other: Rule = { Name: 'other', Actions: [{ Drop: {} }] };
  const cases: Rule[][] = [
    [other], [rule, other], [{ ...rule, Actions: [] }], [{ ...rule, Actions: [{ Reply }, { Drop: {} }] }],
    [{ ...rule, Unless: [{ BooleanExpression: { Evaluate: { Attribute: 'TLS' }, Operator: 'IS_TRUE' } }] }],
    [{ ...rule, Actions: [{ Reply: { ...Reply, RoleArn: 'other' } }] }],
  ];
  for (const rules of cases) {
    state.rules = rules;
    await assert.rejects(handler({ RequestType: 'Reconcile' }), /unrecognized/);
    await assert.rejects(handler({
      RequestType: 'Update', ResourceProperties: properties, OldResourceProperties: properties,
    }), /unrecognized/);
  }
  state.rules = [];
  state.tracking = { MessageThreading: { ...MessageThreading, ReplyRuleSetArn: 'other' } };
  await assert.rejects(handler({ RequestType: 'Reconcile' }), /different reply rule set/);
  assert.deepEqual(writes, []);
});

test('failed verification prevents enabling threaded sends', async t => {
  const { state, writes } = fixture(t);
  state.staleReads = 99;
  await assert.rejects(handler({ RequestType: 'Create', ResourceProperties: properties }), /verify Mail Manager/);
  assert.deepEqual(writes, [install]);
});

test('CloudFormation owns deletion, including when rolling back a create', async t => {
  const manager = t.mock.method(MailManagerClient.prototype, 'send', async () => assert.fail());
  const ses = t.mock.method(SESv2Client.prototype, 'send', async () => assert.fail());
  const result = await handler({ RequestType: 'Delete', ResourceProperties: properties });
  assert.equal(result.PhysicalResourceId, Reply.ConfigurationSetName);
  assert.equal(manager.mock.callCount() + ses.mock.callCount(), 0);
});
