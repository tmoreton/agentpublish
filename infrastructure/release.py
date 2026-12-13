"""Release the production stack and website from a GitHub-hosted runner."""

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
from urllib.error import URLError
from urllib.request import urlopen
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
STACK = "AgentPublish-prod"
ORIGIN = "https://agentpublish.ai"
REGION = "us-east-1"
CDK = ["pnpm", "--dir", "infrastructure", "exec", "cdk"]


def settings(raw):
    try:
        config = json.loads(raw)
    except ValueError:
        sys.exit("Set the production CDK_CONTEXT_JSON secret to a JSON object.")
    expected = dict(stage="prod", region=REGION, webDomain="agentpublish.ai",
                    apiDomain="api.agentpublish.ai", emailMode="live")
    if not isinstance(config, dict) or any(config.get(k) != v for k, v in expected.items()):
        sys.exit("Incorrect production stack target.")
    required = ("agentLimit channelLimit subscriberLimit monthlyPostLimit monthlyEmailLimit "
                "monthlyAgentEmailLimit attachmentByteLimit budgetUsd publicSignup publicAgentOnboarding "
                "sender senderIdentity apiCertificateArn alertEmail adminEmails betaEmails oauthClients "
                "emailReplies brandedSignInEmails trustedDevices googleAnalytics").split()
    if any(k not in config for k in required):
        sys.exit("Incomplete production configuration. Check the environment secret.")
    return config


def run(label, command):
    # The repository is public. CDK diffs, outputs and AWS errors can contain private settings.
    print(label, flush=True)
    proc = subprocess.run(command, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          text=True, errors="replace")
    log = re.sub(r"\x1b\[[0-9;]*m", "", proc.stdout)
    if proc.returncode:
        actions = sorted(set(re.findall(r"(?i)(?:perform: |perform )([a-z0-9-]+:[a-z]+)", log)))
        failures = sorted(set(re.findall(r"(?:UPDATE_FAILED|CREATE_FAILED)\s*\|\s*(AWS::\w+::\w+)", log)))
        if actions:
            print("Denied AWS actions:", ", ".join(actions))
        if failures:
            print("Failed resource types:", ", ".join(failures))
        sys.exit(f"{label} failed. Inspect the stack events or reproduce the step with private logs.")
    return log


def synth(config, assembly):
    context = ROOT / "infrastructure/cdk.context.json"
    with context.open("x") as f:
        json.dump(config, f)
    try:
        run("Synthesize production", CDK + ["synth", STACK, "--quiet", "--strict", "--no-lookups",
                                             "-c", "githubDeploy=true", "--output", str(assembly)])
    finally:
        context.unlink()
    template = assembly / f"{STACK}.template.json"
    flags = {"emailReplies": "--email-replies", "brandedSignInEmails": "--branded-sign-in-emails",
             "googleAnalytics": "--google-analytics"}
    run("Check stack isolation", ["node", "infrastructure/check-template.mjs", str(template),
                                  "--github-deploy", *[v for k, v in flags.items() if config[k] == "true"]])


def verify_release():
    archive = "downloads/agentpublish-source.zip"
    with ZipFile(ROOT / "apps/web/out" / archive) as source:
        if source.comment.decode() != os.environ["GITHUB_SHA"]:
            sys.exit("The source archive is for a different commit.")
    for attempt in range(18):
        try:
            with urlopen(ORIGIN + "/api/health", timeout=10) as res:
                healthy = json.load(res).get("status") == "ok"
            with urlopen(ORIGIN + "/" + archive, timeout=20) as res:
                released = res.read() == (ROOT / "apps/web/out" / archive).read_bytes()
            if healthy and released:
                print("Verified live API and the published source archive for this commit.")
                return
        except (URLError, TimeoutError, ValueError):
            pass
        if attempt < 17:
            time.sleep(5)
    sys.exit("Deployment finished but the live API or download did not match. Check Amplify.")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["Preview", "Deploy"])
    args = parser.parse_args()
    os.umask(0o077)
    config = settings(os.environ.pop("CDK_CONTEXT_JSON", ""))
    with tempfile.TemporaryDirectory() as folder:
        assembly = Path(folder) / "cdk.out"
        outputs = Path(folder) / "outputs.json"
        synth(config, assembly)
        target = [STACK, "--app", str(assembly), "--exclusively"]
        diff = run("Compare with production", CDK + ["diff", *target, "--no-change-set"])
        for op, resource, logical in re.findall(r"^\[([+~-])\] (AWS::[\w:]+|Custom::\w+) (\S+)", diff, re.M):
            print(f"[{op}] {resource} {logical}")
        if args.mode == "Preview":
            print("Preview complete. No changes deployed.")
            return
        run("Update production stack", CDK + ["deploy", *target, "--method", "direct",
            "--require-approval", "never", "--outputs-file", str(outputs), "--progress", "events"])
        output = json.loads(outputs.read_text())[STACK]
        if output["PublicOrigin"].rstrip("/") != ORIGIN or output["AmplifyBranch"] != "prod":
            sys.exit("Unexpected Amplify destination.")
        run("Publish production website", [sys.executable, "infrastructure/publish-site.py", str(outputs),
                                           "--stage", "prod", "--region", REGION])
        verify_release()


if __name__ == "__main__":
    main()
