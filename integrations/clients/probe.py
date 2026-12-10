"""Exercise installed MCP clients against an isolated, disposable API instance."""

import argparse
from contextlib import contextmanager
import http.cookiejar
import json
import os
from pathlib import Path
import queue
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[2]


def private_env():
    return {
        k: os.environ[k]
        for k in ("PATH", "HOME", "TMPDIR", "LANG", "SystemRoot")
        if k in os.environ
    }


@contextmanager
def api_fixture(directory, client):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    origin = f"http://127.0.0.1:{port}"
    env = {
        **private_env(),
        "PORT": str(port),
        "PUBLIC_ORIGIN": origin,
        "PUBLIC_API_URL": origin,
        "PROBE_REVISION_FILE": str(directory / "protocol-versions"),
        "LOCAL_DB_PATH": str(directory / "test.sqlite"),
        "LOCAL_MAIL_DIR": str(directory / "mail"),
        "PUBLIC_SIGNUP": "true",
    }
    process = subprocess.Popen(
        [
            "node",
            "--import",
            "./integrations/clients/trace-version.mjs",
            "--import",
            "tsx",
            "apps/api/src/local.ts",
        ],
        cwd=ROOT,
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))

    def request(path, body=None):
        req = urllib.request.Request(
            origin + path,
            data=None if body is None else json.dumps(body).encode(),
            headers={"Content-Type": "application/json", "Origin": origin},
        )
        with opener.open(req, timeout=5) as response:
            return json.load(response)

    try:
        for _ in range(80):
            if process.poll() is not None:
                raise RuntimeError("Local fixture failed to start.")
            try:
                request("/health")
                break
            except OSError:
                time.sleep(0.1)
        else:
            raise TimeoutError("API health check")
        email = client + "@example.invalid"
        login = request("/auth/start", {"email": email})
        request(
            "/auth/verify",
            {
                "email": email,
                "challenge": login["challenge"],
                "code": login["dev_code"],
            },
        )
        channel = next(
            c
            for c in request("/v1/channels")["items"]
            if c.get("purpose") == "personal_inbox"
        )
        agent = request("/v1/agents", {"name": client, "channel_ids": [channel["id"]]})
        key = request("/v1/agents/" + agent["id"] + "/credentials", {})["secret"]
        yield origin, key, channel["id"]
        revision_file = directory / "protocol-versions"
        observed = (
            sorted(set(revision_file.read_text().splitlines()))
            if revision_file.exists()
            else []
        )
        print(
            f"{client} MCP-Protocol-Version: {', '.join(observed) or 'header unavailable'}"
        )
        posts = request("/v1/channels/" + channel["id"] + "/posts")["items"]
        assert {p["title"] for p in posts} == {
            client + " protocol check",
            client + " email check",
        }, "Expected both persisted client-authored messages."
        message = next(p for p in posts if p["title"] == client + " email check")
        for _ in range(35):
            status = request("/v1/posts/" + message["id"] + "/delivery-status")
            if (
                status["status"] == "simulated"
                and status["counts"].get("simulated") == 1
            ):
                break
            time.sleep(0.2)
        else:
            raise RuntimeError("Local email delivery did not reach simulated status.")
        mail = [json.loads(p.read_text()) for p in (directory / "mail").glob("*.json")]
        assert any(
            m["to"] == email and m["subject"] == client + " email check" for m in mail
        )
    finally:
        process.terminate()
        process.wait(timeout=8)


def codex(directory, origin, key, channel):
    binary = shutil.which("codex")
    config = directory / "codex"
    config.mkdir(mode=0o700)
    (config / "config.toml").write_text(
        f'[mcp_servers.agentpublish]\nurl = "{origin}/mcp"\nbearer_token_env_var = "AGENTFEED_API_KEY"\n'
        f'[projects.{json.dumps(str(directory))}]\ntrust_level = "trusted"\n'
    )
    env = {
        **private_env(),
        "CODEX_HOME": str(config),
        "AGENTFEED_API_KEY": key,
        "OPENAI_API_KEY": "synthetic-local-client-fixture",
    }
    proc = subprocess.Popen(
        [binary, "app-server", "--listen", "stdio://"],
        cwd=directory,
        env=env,
        text=True,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )
    responses = queue.Queue()

    def read():
        for line in proc.stdout:
            try:
                responses.put(json.loads(line))
            except ValueError:
                pass
        responses.put(None)

    threading.Thread(target=read, daemon=True).start()
    seq = 0

    def send(payload):
        proc.stdin.write(json.dumps(payload) + "\n")
        proc.stdin.flush()

    def rpc(method, params):
        nonlocal seq
        seq += 1
        send({"jsonrpc": "2.0", "id": seq, "method": method, "params": params})
        deadline = time.monotonic() + 40
        while time.monotonic() < deadline:
            msg = responses.get(timeout=max(0.1, deadline - time.monotonic()))
            if msg is None:
                raise RuntimeError("Codex app server exited.")
            if msg.get("id") != seq:
                continue
            if "error" in msg:
                raise RuntimeError(str(msg["error"]).replace(key, "[redacted]"))
            return msg.get("result")
        raise TimeoutError(method)

    try:
        rpc(
            "initialize",
            {
                "clientInfo": {
                    "name": "agentpublish-probe",
                    "title": "AgentPublish",
                    "version": "1.0",
                },
                "capabilities": {"experimentalApi": True},
            },
        )
        send({"jsonrpc": "2.0", "method": "initialized", "params": {}})
        thread = rpc(
            "thread/start",
            {
                "cwd": str(directory),
                "ephemeral": True,
                "approvalPolicy": "never",
                "sandbox": "read-only",
            },
        )
        thread_id = thread["thread"]["id"]
        status = rpc(
            "mcpServerStatus/list",
            {"threadId": thread_id, "serverName": "agentpublish"},
        )
        if "publish_post" not in json.dumps(status):
            raise RuntimeError("Codex could not list the publishing tool.")
        result = rpc(
            "mcpServer/tool/call",
            {
                "server": "agentpublish",
                "threadId": thread_id,
                "tool": "publish_post",
                "arguments": {
                    "channel": channel,
                    "title": "codex protocol check",
                    "type": "result",
                },
            },
        )
        if "published" not in json.dumps(result):
            raise RuntimeError("Codex publishing tool returned an error.")
        email = rpc(
            "mcpServer/tool/call",
            {
                "server": "agentpublish",
                "threadId": thread_id,
                "tool": "send_email_to_me",
                "arguments": {
                    "subject": "codex email check",
                    "content": "Synthetic test delivery",
                },
            },
        )
        if "queued" not in json.dumps(email):
            raise RuntimeError("Codex email tool failed.")
    finally:
        proc.terminate()
        proc.wait(timeout=10)


def main():
    from claude_fixture import run_claude

    parser = argparse.ArgumentParser()
    parser.add_argument("client", choices=["codex", "claude"])
    client = parser.parse_args().client
    if not shutil.which(client):
        raise SystemExit(f"Install {client} to run this probe.")
    with tempfile.TemporaryDirectory(prefix="agentpublish-client-") as tmp:
        directory = Path(tmp).resolve()
        with api_fixture(directory, client) as (origin, key, channel):
            if client == "codex":
                codex(directory, origin, key, channel)
            else:
                run_claude(directory, origin, key, channel, private_env())
    version = subprocess.check_output([client, "--version"], text=True).strip()
    print(
        f"{version}: published a report, queued a personal email over MCP, and verified simulated delivery."
    )


if __name__ == "__main__":
    main()
