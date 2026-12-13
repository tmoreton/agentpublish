#!/usr/bin/env python3
"""Poll the personal inbox and pass each new reply as JSON to a trusted local program."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from uuid import UUID

CLI = Path(__file__).resolve().parents[2] / "packages/cli/bin/agentfeed.mjs"


def cli(args, *command, body=""):
    argv = ["node", str(CLI), *command]
    if args.credential_file:
        argv.extend(["--credential-file", args.credential_file])
    result = subprocess.run(argv, input=body.encode(), capture_output=True, timeout=30)
    if result.returncode:
        raise RuntimeError("AgentPublish command failed: " + command[0])
    return json.loads(result.stdout)


def pages(args, *command):
    page = cli(args, *command)
    while True:
        yield from page["items"]
        cursor = page.get("next_cursor")
        if not cursor:
            return
        page = cli(args, *command, "--cursor", cursor)


def handle(args, item):
    thread, reply = str(UUID(item["thread_id"])), str(UUID(item["id"]))
    if item["role"] != "user":
        raise ValueError("Expected a human reply.")
    if args.send_answer:
        # A previous run may have queued the answer and lost its response before acknowledging.
        history = list(pages(args, "thread", thread))
        if any(turn["role"] == "agent" and turn.get("reply_id") == reply for turn in history):
            return
        item = {**item, "history": history}

    # Keep the executable and arguments fixed. Never interpolate mail into a shell
    # command or pass the API key or unrelated environment secrets to the handler.
    names = ("PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "SYSTEMROOT")
    process = subprocess.run(
        args.command, input=json.dumps(item).encode(), timeout=args.timeout, check=True,
        env={name: os.environ[name] for name in names if name in os.environ},
        stdout=subprocess.PIPE if args.send_answer else subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    if args.send_answer:
        output = json.loads(process.stdout)
        if (not isinstance(output, dict) or set(output) != {"answer"} or
                not isinstance(output["answer"], str) or not output["answer"].strip()):
            raise ValueError("Expected one JSON answer.")
        sent = cli(args, "reply", thread, reply, "--file", "-",
                   "--idempotency-key", "watch-reply-" + reply, body=output["answer"])
        if sent.get("thread_id") != thread or sent.get("status") != "queued" or not sent.get("message_id"):
            raise ValueError("Unconfirmed send.")


ERRORS = (OSError, ValueError, KeyError, TypeError, RuntimeError, subprocess.SubprocessError)


def poll(args):
    failed = False
    for item in pages(args, "inbox"):
        try:
            handle(args, item)
            cli(args, "acknowledge-email", item["thread_id"], item["id"])
        except ERRORS:
            # Do not print untrusted message content, command output or credentials.
            print("Processing or acknowledgement failed. Pending replies will be retried.", file=sys.stderr)
            failed = True
    return failed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--credential-file", help="private CLI connection file")
    parser.add_argument("--once", action="store_true", help="poll all current pages once, then exit")
    parser.add_argument("--interval", type=int, default=30, help="seconds between polls (default 30, minimum 5)")
    parser.add_argument("--timeout", type=int, default=300, help="seconds allowed per local invocation")
    parser.add_argument("--send-answer", action="store_true",
                        help='send the handler\'s {"answer": "Markdown"} output back in the same thread')
    parser.add_argument("command", nargs=argparse.REMAINDER, help="-- PROGRAM [ARG ...]")
    args = parser.parse_args()
    if args.command[:1] == ["--"]:
        args.command = args.command[1:]
    if not args.command or args.interval < 5 or args.timeout < 1:
        parser.error("Use an interval of at least 5 seconds, a positive timeout and -- PROGRAM [ARG ...].")
    os.umask(0o077)
    while True:
        try:
            failed = poll(args)
        except ERRORS:
            print("Inbox unavailable. Check Node.js, API credentials and reply permission.", file=sys.stderr)
            failed = True
        if args.once:
            return int(failed)
        time.sleep(args.interval)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
