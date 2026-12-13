import { MailManagerClient, UpdateRuleSetCommand, type ReplyAction } from '@aws-sdk/client-mailmanager';
import { SESv2Client, UpdateConfigurationSetCommand, type MessageThreading } from '@aws-sdk/client-sesv2';

const manager = new MailManagerClient({});
const ses = new SESv2Client({});

export type ThreadingProperties = {
  RuleSetId: string;
  Reply: ReplyAction & { ConfigurationSetName: string };
  MessageThreading: MessageThreading;
};

export async function handler(event: {
  RequestType: 'Create' | 'Update' | 'Delete';
  ResourceProperties: ThreadingProperties;
}) {
  const { RuleSetId, Reply, MessageThreading } = event.ResourceProperties;
  const { ConfigurationSetName } = Reply;
  // CloudFormation deletes the dedicated configuration set before its rule
  // set. No SDK deletes or changes to other configuration sets are needed.
  if (event.RequestType !== 'Delete') {
    await manager.send(new UpdateRuleSetCommand({
      RuleSetId,
      Rules: [{ Name: 'agent-replies', Actions: [{ Reply }] }],
    }));
    await ses.send(new UpdateConfigurationSetCommand({
      ConfigurationSetName,
      TrackingOptions: { MessageThreading },
    }));
  }
  return { PhysicalResourceId: ConfigurationSetName };
}
