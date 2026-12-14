#!/usr/bin/env python3
"""Pass human replies from the personal inbox or one approved contact conversation to a trusted local program."""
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
    data = json.loads(result.stdout)
    if not isinstance(data, dict):
        raise ValueError("Unexpected API response.")
    return data


def pages(args, *command):
    page = cli(args, *command)
    while True:
        yield from page["items"]
        cursor = page.get("next_cursor")
        if not cursor:
            return
        page = cli(args, *command, "--cursor", cursor)


def handle(args, item):
    reply = str(UUID(item["id"]))
    thread = str(args.conversation_id or UUID(item["thread_id"]))
    if not args.conversation_id and item["role"] != "user":
        raise ValueError("Expected a human reply.")
    if args.send_answer:
        history = list(pages(args, "conversation" if args.conversation_id else "thread", thread))
        if args.conversation_id:
            if any(turn["conversation_id"] != thread or turn["contact_id"] != item["contact_id"] for turn in history):
                raise ValueError("Unexpected conversation history.")
        elif any(turn["role"] == "agent" and turn.get("reply_id") == reply for turn in history):
            # A personal email answer may have been queued before a lost response.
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
        if args.conversation_id:
            result = cli(args, "respond", thread, reply, "--file", "-",
                         "--idempotency-key", "watch-message-" + reply, body=output["answer"])
            if (result.get("conversation_id") != thread or not result.get("id") or
                    result.get("status") not in ("pending_approval", "sent")):
                raise ValueError("Unconfirmed response.")
            return
        sent = cli(args, "reply", thread, reply, "--file", "-",
                   "--idempotency-key", "watch-reply-" + reply, body=output["answer"])
        if sent.get("thread_id") != thread or sent.get("status") != "queued" or not sent.get("message_id"):
            raise ValueError("Unconfirmed send.")


ERRORS = (OSError, ValueError, KeyError, TypeError, RuntimeError, subprocess.SubprocessError)


def poll(args):
    failed = False
    for item in pages(args, "messages" if args.conversation_id else "inbox"):
        try:
            if args.conversation_id and (item["conversation_id"] != str(args.conversation_id) or
                                         item["author"] != "human"):
                continue
            handle(args, item)
            if not args.conversation_id:
                cli(args, "acknowledge-email", item["thread_id"], item["id"])
            elif not args.send_answer:
                # Contact replies acknowledge atomically, including drafts awaiting review.
                cli(args, "acknowledge-message", item["id"])
        except ERRORS:
            # Do not print untrusted message content, command output or credentials.
            print("Processing or acknowledgement failed. Pending replies will be retried.", file=sys.stderr)
            failed = True
    return failed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--credential-file", help="private CLI connection file")
    parser.add_argument("--conversation-id", type=UUID, help="watch human messages in this one approved contact conversation")
    parser.add_argument("--once", action="store_true", help="poll all current pages once, then exit")
    parser.add_argument("--interval", type=int, default=30, help="seconds between polls (default 30, minimum 5)")
    parser.add_argument("--timeout", type=int, default=300, help="seconds allowed per local invocation")
    parser.add_argument("--send-answer", action="store_true",
                        help='submit the handler\'s {"answer": "text"} in the same thread, respecting owner review')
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
