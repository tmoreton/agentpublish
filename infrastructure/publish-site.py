#!/usr/bin/env python3
"""Upload a verified static export to the Amplify app in one CDK outputs file."""

import argparse
import http.client
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
from urllib.parse import urlsplit
from zipfile import ZipFile, ZIP_DEFLATED


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("outputs", type=Path)
    parser.add_argument("--stage", choices=["dev", "prod"], required=True)
    parser.add_argument("--region", help="AWS region (defaults to your AWS CLI configuration)")
    parser.add_argument("--build", action="store_true",
                        help="Build the web export using this stack's public origin before uploading.")
    args = parser.parse_args()
    output = json.loads(args.outputs.read_text())[f"AgentPublish-{args.stage}"]
    branch = output["AmplifyBranch"]
    if branch != args.stage:
        raise SystemExit("Branch mismatch in stack outputs.")
    root = Path(__file__).resolve().parents[1]
    origin = output["PublicOrigin"].rstrip("/")
    directory = root / "apps/web/out"
    if args.build:
        subprocess.run(["pnpm", "--dir", "apps/web", "build"], cwd=root, check=True,
                       env={**os.environ, "NEXT_PUBLIC_AGENTPUBLISH_ORIGIN": origin})
    if not (directory / "index.html").is_file():
        raise SystemExit("Pass --build to produce the static export for this stack.")
    discovery = json.loads((directory / "openapi.json").read_text())
    if discovery["servers"][0]["url"] != origin + "/api":
        raise SystemExit("The export points to a different API. Pass --build to build for this stack.")
    if origin == "https://agentpublish.ai" and args.stage == "prod":
        subprocess.run(["pnpm", "source:archive"], cwd=root, check=True)

    def amplify(command, *more):
        result = subprocess.run(
            [
                "aws",
                "amplify",
                command,
                *(["--region", args.region] if args.region else []),
                "--app-id",
                output["AmplifyAppId"],
                "--branch-name",
                branch,
                *more,
                "--output",
                "json",
                "--no-cli-pager",
            ],
            check=True,
            stdout=subprocess.PIPE,
        )
        return json.loads(result.stdout)

    with tempfile.TemporaryDirectory() as tmp:
        archive = Path(tmp) / "site.zip"
        with ZipFile(archive, "w", ZIP_DEFLATED) as zipped:
            for path in directory.rglob("*"):
                if path.is_file():
                    zipped.write(path, path.relative_to(directory))
        upload = amplify("create-deployment")
        endpoint = urlsplit(upload["zipUploadUrl"])
        if endpoint.scheme != "https":
            raise SystemExit("Expected an HTTPS deployment upload.")
        connection = http.client.HTTPSConnection(endpoint.hostname, timeout=120)
        with archive.open("rb") as stream:
            connection.request(
                "PUT",
                endpoint.path + "?" + endpoint.query,
                body=stream,
                headers={
                    "Content-Type": "application/zip",
                    "Content-Length": str(archive.stat().st_size),
                },
            )
            response = connection.getresponse()
            response.read()
            if response.status // 100 != 2:
                raise SystemExit(f"Amplify upload failed ({response.status}).")
        connection.close()
        job = upload["jobId"]
        amplify("start-deployment", "--job-id", job)
        for _ in range(120):
            state = amplify("get-job", "--job-id", job)["job"]["summary"]["status"]
            if state == "SUCCEED":
                print(output["PublicOrigin"])
                return
            if state in ("FAILED", "CANCELLED"):
                raise SystemExit(f"Amplify deployment {state.lower()}.")
            time.sleep(5)
        raise SystemExit("Timed out waiting for the Amplify deployment.")


if __name__ == "__main__":
    main()
