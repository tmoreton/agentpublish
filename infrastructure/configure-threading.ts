import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import {
  GetRuleSetCommand, MailManagerClient, UpdateRuleSetCommand, type ReplyAction, type Rule,
} from '@aws-sdk/client-mailmanager';
import {
  GetConfigurationSetCommand, SESv2Client, UpdateConfigurationSetCommand, type MessageThreading,
} from '@aws-sdk/client-sesv2';

const manager = new MailManagerClient({});
const ses = new SESv2Client({});

export type ThreadingProperties = {
  RuleSetId: string;
  Reply: ReplyAction & { ConfigurationSetName: string };
  MessageThreading: MessageThreading;
};

// SES may return empty condition lists and explicit defaults on read.
function matches(rules: Rule[], expected: ReplyAction) {
  const [rule] = rules;
  if (rules.length !== 1 || rule.Name !== 'agent-replies' || rule.Conditions?.length || rule.Unless?.length ||
      rule.Actions?.length !== 1) return false;
  const reply = rule.Actions[0].Reply;
  return !!reply && reply.Engine?.Lambda?.FunctionArn === expected.Engine?.Lambda?.FunctionArn &&
    reply.RoleArn === expected.RoleArn && reply.FromEmailAddress === expected.FromEmailAddress &&
    reply.ConfigurationSetName === expected.ConfigurationSetName &&
    (reply.ActionFailurePolicy ?? 'CONTINUE') === (expected.ActionFailurePolicy ?? 'CONTINUE') &&
    (reply.RetryTimeMinutes ?? 2160) === (expected.RetryTimeMinutes ?? 2160);
}

async function verify(label: string, check: () => Promise<boolean>) {
  for (const ms of [0, 500, 1000, 2000]) {
    if (ms) await delay(ms);
    if (await check()) return;
  }
  throw new Error('Failed to verify ' + label);
}

export async function handler(event: {
  RequestType: 'Create' | 'Update' | 'Delete';
  ResourceProperties: ThreadingProperties;
  OldResourceProperties?: ThreadingProperties;
} | { RequestType: 'Reconcile' }) {
  const { RuleSetId, Reply, MessageThreading }: ThreadingProperties = event.RequestType === 'Reconcile'
    ? JSON.parse(process.env.THREADING_SETTINGS!) : event.ResourceProperties;
  const previous = event.RequestType === 'Update' ? event.OldResourceProperties : undefined;
  const { ConfigurationSetName } = Reply;
  const result = { PhysicalResourceId: ConfigurationSetName };
  // CloudFormation owns deletion of both resources.
  if (event.RequestType === 'Delete') return result;

  const readRules = async () => {
    const live = await manager.send(new GetRuleSetCommand({ RuleSetId }));
    if (live.RuleSetArn !== MessageThreading.ReplyRuleSetArn || !live.Rules)
      throw new Error('Unexpected Mail Manager rule set');
    return live.Rules;
  };
  const readTracking = async () => {
    const live = await ses.send(new GetConfigurationSetCommand({ ConfigurationSetName }));
    if (live.ConfigurationSetName !== ConfigurationSetName) throw new Error('Unexpected SES configuration set');
    return live.TrackingOptions;
  };
  const [rules, tracking] = await Promise.all([readRules(), readTracking()]);
  const linked = tracking?.MessageThreading?.ReplyRuleSetArn;
  if (linked && linked !== MessageThreading.ReplyRuleSetArn && linked !== previous?.MessageThreading.ReplyRuleSetArn)
    throw new Error('Refusing to replace a different reply rule set');

  // UpdateRuleSet replaces the whole list. Only install into an empty set
  // or replace the exact action from the previous CloudFormation template.
  if (!matches(rules, Reply)) {
    if (rules.length && !(previous?.RuleSetId === RuleSetId && matches(rules, previous.Reply)))
      throw new Error('Refusing to replace unrecognized Mail Manager rules');
    await manager.send(new UpdateRuleSetCommand({
      RuleSetId,
      Rules: [{ Name: 'agent-replies', Actions: [{ Reply }] }],
    }));
    await verify('Mail Manager reply action', async () => matches(await readRules(), Reply));
  }
  if (!isDeepStrictEqual(tracking?.MessageThreading, MessageThreading)) {
    await ses.send(new UpdateConfigurationSetCommand({
      ConfigurationSetName,
      TrackingOptions: { ...tracking, MessageThreading },
    }));
    await verify('SES message threading', async () =>
      isDeepStrictEqual((await readTracking())?.MessageThreading, MessageThreading));
  }
  return result;
}
