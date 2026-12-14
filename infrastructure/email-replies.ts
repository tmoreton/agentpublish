import {
  CustomResource, Duration, RemovalPolicy, Stack,
  aws_events as events, aws_events_targets as targets,
  aws_iam as iam, aws_lambda as lambda, aws_lambda_nodejs as node, aws_logs as logs,
  aws_ses as ses, custom_resources as cr,
} from 'aws-cdk-lib';
import type { ThreadingProperties } from './configure-threading.js';

export function configureEmailReplies(stack: Stack, props: {
  root: string;
  sender: string;
  identityArn: string;
  replyEngine: lambda.IFunction;
  config: ses.CfnConfigurationSet;
  configArn: string;
}) {
  const { root, sender, identityArn, replyEngine, config, configArn } = props;
  // This set is exclusively for threaded sends. CFN owns both resources, but
  // its schemas don't yet expose the Reply action or MessageThreading.
  const rules = new ses.CfnMailManagerRuleSet(stack, 'EmailReplyRules', {
    ruleSetName: config.name,
    rules: [],
  });
  config.addResourceDependency(rules);
  const actionRole = new iam.Role(stack, 'EmailReplyActionRole', {
    assumedBy: new iam.ServicePrincipal('ses.amazonaws.com', {
      conditions: {
        StringEquals: { 'aws:SourceAccount': stack.account },
        ArnEquals: { 'aws:SourceArn': rules.attrRuleSetArn },
      },
    }),
    inlinePolicies: {
      Reply: new iam.PolicyDocument({
        statements: [
          new iam.PolicyStatement({ actions: ['lambda:InvokeFunction'], resources: [replyEngine.functionArn] }),
          new iam.PolicyStatement({
            actions: ['ses:SendEmail', 'ses:SendRawEmail'],
            resources: [identityArn, configArn],
            conditions: { StringEquals: { 'ses:FromAddress': sender } },
          }),
        ],
      }),
    },
  });
  const settings: ThreadingProperties = {
    RuleSetId: rules.attrRuleSetId,
    Reply: {
      RoleArn: actionRole.roleArn,
      Engine: { Lambda: { FunctionArn: replyEngine.functionArn } },
      FromEmailAddress: sender,
      ConfigurationSetName: config.ref,
      ActionFailurePolicy: 'CONTINUE',
    },
    MessageThreading: {
      Status: 'ENABLED',
      ReplyRuleSetArn: rules.attrRuleSetArn,
      ReplyToLocalPartPrefix: 'reply',
      ReplyToDisplayName: 'AgentPublish',
    },
  };
  // Bundle a known SDK version. The Lambda runtime's SDK may silently omit
  // unsupported fields when serializing an update.
  const setup = new node.NodejsFunction(stack, 'ConfigureThreading', {
    entry: `${root}infrastructure/configure-threading.ts`,
    handler: 'handler',
    runtime: lambda.Runtime.NODEJS_24_X,
    architecture: lambda.Architecture.ARM_64,
    timeout: Duration.seconds(60),
    environment: { THREADING_SETTINGS: stack.toJsonString(settings) },
    bundling: { minify: true, externalModules: [], target: 'node24' },
    depsLockFilePath: `${root}pnpm-lock.yaml`,
    logGroup: new logs.LogGroup(stack, 'ConfigureThreadingLogs', {
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: RemovalPolicy.RETAIN,
    }),
  });
  setup.addToRolePolicy(new iam.PolicyStatement({
    actions: ['ses:GetRuleSet', 'ses:UpdateRuleSet'], resources: [rules.attrRuleSetArn],
  }));
  setup.addToRolePolicy(new iam.PolicyStatement({ actions: ['ses:GetConfigurationSet'], resources: [configArn] }));
  // SES authorizes a threading update against both linked resources.
  setup.addToRolePolicy(new iam.PolicyStatement({
    actions: ['ses:UpdateConfigurationSet'], resources: [configArn, rules.attrRuleSetArn],
  }));
  setup.addToRolePolicy(new iam.PolicyStatement({
    actions: ['iam:PassRole'],
    resources: [actionRole.roleArn],
    conditions: { StringEquals: { 'iam:PassedToService': 'ses.amazonaws.com' } },
  }));
  const provider = new cr.Provider(stack, 'ThreadingProvider', { onEventHandler: setup });
  const threading = new CustomResource(stack, 'EmailThreading', {
    serviceToken: provider.serviceToken,
    resourceType: 'Custom::EmailThreading',
    properties: {
      ...settings,
      // A tag-only update can reapply the native empty Rules list. Ensure
      // CloudFormation runs this provider after either resource changes.
      RuleSetTags: rules.cdkTagManager.renderedTags,
      ConfigurationSetTags: config.cdkTagManager.renderedTags,
    },
  });
  // Rollback can reset Rules even if CloudFormation never reached the
  // provider. Use the current Lambda settings, never a stale event payload.
  new events.Rule(stack, 'CheckReplyRouting', {
    eventPattern: {
      source: ['aws.cloudformation'],
      detailType: ['CloudFormation Stack Status Change'],
      detail: {
        'stack-id': [stack.stackId],
        'status-details': { status: ['UPDATE_COMPLETE', 'UPDATE_ROLLBACK_COMPLETE'] },
      },
    },
    targets: [new targets.LambdaFunction(setup, {
      event: events.RuleTargetInput.fromObject({ RequestType: 'Reconcile' }),
    })],
  });
  return { threading, setup };
}
