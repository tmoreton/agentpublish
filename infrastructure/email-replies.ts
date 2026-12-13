import {
  CustomResource, Duration, RemovalPolicy, Stack,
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
  // Bundle a known SDK version. The Lambda runtime's SDK may silently omit
  // unsupported fields when serializing an update.
  const setup = new node.NodejsFunction(stack, 'ConfigureThreading', {
    entry: `${root}infrastructure/configure-threading.ts`,
    handler: 'handler',
    runtime: lambda.Runtime.NODEJS_24_X,
    architecture: lambda.Architecture.ARM_64,
    timeout: Duration.seconds(60),
    bundling: { minify: true, externalModules: [], target: 'node24' },
    depsLockFilePath: `${root}pnpm-lock.yaml`,
    logGroup: new logs.LogGroup(stack, 'ConfigureThreadingLogs', {
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: RemovalPolicy.RETAIN,
    }),
  });
  setup.addToRolePolicy(new iam.PolicyStatement({ actions: ['ses:UpdateRuleSet'], resources: [rules.attrRuleSetArn] }));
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
  return new CustomResource(stack, 'EmailThreading', {
    serviceToken: provider.serviceToken,
    resourceType: 'Custom::EmailThreading',
    properties: {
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
    } satisfies ThreadingProperties,
  });
}
