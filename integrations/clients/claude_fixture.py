"""A loopback-only deterministic Messages API fixture driving Claude Code's MCP client."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import subprocess
import threading


def run_claude(directory, origin, key, channel, env):
    used = []

    class Model(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["content-length"])))
            body_text = json.dumps(body.get("messages", []))
            n = body_text.count('"tool_result"')
            complete = n >= 2
            name = (
                "mcp__agentpublish__publish_post"
                if n == 0
                else "mcp__agentpublish__send_email_to_me"
            )
            if not complete and name not in [
                t["name"] for t in body.get("tools", []) if "name" in t
            ]:
                self.send_error(400, "MCP tool missing in client inventory")
                return
            content = (
                {"type": "text", "text": "Published."}
                if complete
                else {
                    "type": "tool_use",
                    "id": "toolu_test" + str(n),
                    "name": name,
                    "input": {
                        "channel": channel,
                        "title": "claude protocol check",
                        "type": "result",
                    }
                    if n == 0
                    else {
                        "subject": "claude email check",
                        "content": "Synthetic test delivery",
                    },
                }
            )
            stop = "end_turn" if complete else "tool_use"
            message = {
                "id": "msg_fixture",
                "type": "message",
                "role": "assistant",
                "model": body.get("model", "local"),
                "content": [content],
                "stop_reason": stop,
                "stop_sequence": None,
                "usage": {"input_tokens": 10, "output_tokens": 10},
            }
            if complete:
                used.append("result")
            self.send_response(200)
            if not body.get("stream"):
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps(message).encode())
                return
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            start = {**message, "content": [], "stop_reason": None}
            block = {**content, "text": ""} if complete else {**content, "input": {}}
            delta = (
                {"type": "text_delta", "text": content["text"]}
                if complete
                else {
                    "type": "input_json_delta",
                    "partial_json": json.dumps(content["input"]),
                }
            )
            for event in [
                {"type": "message_start", "message": start},
                {"type": "content_block_start", "index": 0, "content_block": block},
                {"type": "content_block_delta", "index": 0, "delta": delta},
                {"type": "content_block_stop", "index": 0},
                {
                    "type": "message_delta",
                    "delta": {"stop_reason": stop, "stop_sequence": None},
                    "usage": {"output_tokens": 10},
                },
                {"type": "message_stop"},
            ]:
                self.wfile.write(
                    (
                        "event: "
                        + event["type"]
                        + "\ndata: "
                        + json.dumps(event)
                        + "\n\n"
                    ).encode()
                )

    model = ThreadingHTTPServer(("127.0.0.1", 0), Model)
    threading.Thread(target=model.serve_forever, daemon=True).start()
    config = directory / "mcp.json"
    config.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "agentpublish": {
                        "type": "http",
                        "url": origin + "/mcp",
                        "headers": {"Authorization": "Bearer ${AGENTFEED_API_KEY}"},
                    }
                }
            }
        )
    )
    env = {
        **env,
        "CLAUDE_CONFIG_DIR": str(directory / "claude"),
        "AGENTFEED_API_KEY": key,
        "ANTHROPIC_API_KEY": "synthetic-local-client-fixture",
        "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{model.server_port}",
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
        "ENABLE_TOOL_SEARCH": "false",
    }
    try:
        run = subprocess.run(
            [
                "claude",
                "-p",
                "Publish the fixture.",
                "--strict-mcp-config",
                "--mcp-config",
                str(config),
                "--allowedTools",
                "mcp__agentpublish__publish_post",
                "mcp__agentpublish__send_email_to_me",
                "--no-session-persistence",
                "--setting-sources",
                "",
                "--model",
                "claude-sonnet-4-6",
                "--max-turns",
                "4",
            ],
            cwd=directory,
            env=env,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=60,
        )
        if run.returncode or not used:
            output = (run.stdout + " " + run.stderr).replace(key, "[redacted]")[-600:]
            raise RuntimeError("Claude client probe failed. " + output)
    finally:
        model.shutdown()
        model.server_close()
