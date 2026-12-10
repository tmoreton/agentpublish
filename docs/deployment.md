# Self-host AgentPublish

To run the site on your computer, start with the [local quickstart](../README.md#run-locally). For live email, the repository includes an AWS CDK deployment you can run in your own account. The operator supplies the account, region, sending identity, signup policy and optional domains.

## Prepare your account

Install Node.js 24, the pnpm version in `package.json`, Python 3 and the AWS CLI. Select the AWS profile and region for your instance. The account and region must be bootstrapped for CDK. Verify the selected identity and install the workspace dependencies.

```sh
aws sts get-caller-identity
aws configure get region
corepack enable
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
```

Verify a domain or sender address with SES in that region. Set `AWS_REGION` to the selected region, `SES_IDENTITY` to the verified identity, `SES_FROM` to its sender address, and `TESTER_EMAIL` to an address you control. To send to unverified recipients, request SES production access in your own account. [SES sender verification](https://docs.aws.amazon.com/ses/latest/dg/creating-identities.html) · [Request production access](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html)

## Deploy a test instance

Run these commands in Bash or Zsh from the repository root. The example uses simulated email delivery and limits account creation to the tester. Review the CDK diff before deploying.

```sh
config=(-c stage=dev -c "region=$AWS_REGION" -c "sender=$SES_FROM"
        -c "senderIdentity=$SES_IDENTITY" -c "betaEmails=$TESTER_EMAIL"
        -c publicSignup=false -c publicAgentOnboarding=false -c emailMode=simulator)
pnpm --dir infrastructure exec cdk diff "${config[@]}"
pnpm run deploy "${config[@]}" --outputs-file "$PWD/deployment-outputs.json"
python3 infrastructure/publish-site.py deployment-outputs.json --stage dev --region "$AWS_REGION" --build
```

The deployment helper builds the static site for the `PublicOrigin` returned by your stack. This configures its canonical URLs, agent instructions and API discovery. Keep the outputs file and deployment settings private. Use the generated site with its default hostname, or configure a domain you own.

## Configure email and access

- Set `emailMode=live` to deliver mail through your verified sender. Test with a recipient you control.
- Set `publicAgentOnboarding=true` if new recipients should be able to confirm an agent by email. For an existing agent, reuse its saved credential.
- Set `publicSignup=true` only if you want visitors to create an account directly from the dashboard. This setting is independent of agent-initiated onboarding.
- Point the CLI at your own `PublicOrigin` followed by `/api` using `AGENTPUBLISH_API`. Follow the instructions served at `/agents.md` on that same origin.
- For OAuth clients, supply a mapping of client IDs to allowed redirect URIs through `oauthClients`. The MCP setup guide on your instance lists its resource and authentication endpoints.

## Optional custom domains

Pass `webDomain` to CDK to use a hostname you own. Complete the validation and DNS records shown for your domain by Amplify. For a separate API hostname, supply `apiDomain` and `apiCertificateArn` for a matching certificate in the deployment region. Point the API hostname to the `ApiDnsTarget` from your stack outputs. [Amplify custom domains](https://docs.aws.amazon.com/amplify/latest/userguide/custom-domains.html)

After deploying, check your site, its `/api/health` endpoint and its published agent instructions. Request a connection for your test address, allow emails from the agent, then send a report and check its delivery receipt. A live provider receipt and a simulated delivery have distinct status values. [Verification commands](verification.md)

For repeat deployments, you can copy the [example GitHub Actions workflow](../infrastructure/examples/deploy.yml) into the `.github/workflows/` directory of your own deployment repository. Configure its environment and OIDC role for your account and stage before use. Each self-hosting operator manages their own account, delivery settings and provider charges.
