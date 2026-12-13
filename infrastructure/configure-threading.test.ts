import assert from 'node:assert/strict';
import test from 'node:test';
import { MailManagerClient, UpdateRuleSetCommand } from '@aws-sdk/client-mailmanager';
import { SESv2Client, UpdateConfigurationSetCommand } from '@aws-sdk/client-sesv2';
import { handler, type ThreadingProperties } from './configure-threading.js';

const properties: ThreadingProperties = {
  RuleSetId: 'rs-example',
  Reply: {
    Engine: { Lambda: { FunctionArn: 'arn:aws:lambda:us-east-1:111122223333:function:receive' } },
    RoleArn: 'arn:aws:iam::111122223333:role/replies',
    FromEmailAddress: 'reports@example.com',
    ConfigurationSetName: 'test-replies',
  },
  MessageThreading: {
    Status: 'ENABLED',
    ReplyRuleSetArn: 'arn:aws:ses:us-east-1:111122223333:mailmanager-rule-set/rs-example',
  },
};

test('configure the dedicated rule before enabling threading, including on retry and update', async t => {
  const calls: unknown[] = [];
  t.mock.method(MailManagerClient.prototype, 'send', async (cmd: UpdateRuleSetCommand) => {
    assert.ok(cmd instanceof UpdateRuleSetCommand);
    calls.push(cmd.input);
  });
  t.mock.method(SESv2Client.prototype, 'send', async (cmd: UpdateConfigurationSetCommand) => {
    assert.ok(cmd instanceof UpdateConfigurationSetCommand);
    calls.push(cmd.input);
  });
  for (const RequestType of ['Create', 'Create', 'Update', 'Delete'] as const) {
    const result = await handler({ RequestType, ResourceProperties: properties });
    assert.equal(result.PhysicalResourceId, 'test-replies');
    assert.deepEqual(calls.splice(0), RequestType === 'Delete' ? [] : [
      { RuleSetId: 'rs-example', Rules: [{ Name: 'agent-replies', Actions: [{ Reply: properties.Reply }] }] },
      { ConfigurationSetName: 'test-replies', TrackingOptions: { MessageThreading: properties.MessageThreading } },
    ]);
  }
});

test('failed rule installation prevents enabling threaded sends', async t => {
  t.mock.method(MailManagerClient.prototype, 'send', async () => { throw new Error('rejected rule'); });
  const tracking = t.mock.method(SESv2Client.prototype, 'send', async () => {});
  await assert.rejects(handler({ RequestType: 'Create', ResourceProperties: properties }), /rejected rule/);
  assert.equal(tracking.mock.callCount(), 0);
});
