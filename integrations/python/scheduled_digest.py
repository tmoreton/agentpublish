"""Send a saved Reddit Research Digest using the scheduled job's injected connection."""
import argparse
import http.client
import json
import os
import re
import socket
import sys
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def call(path, payload=None):
    base = os.environ["AGENTPUBLISH_API"].rstrip("/")
    url = urlsplit(base)
    local_http = url.scheme == "http" and url.hostname in {"127.0.0.1", "::1", "localhost"}
    if (not url.hostname or url.username is not None or url.password is not None
            or url.query or url.fragment or (url.scheme != "https" and not local_http)):
        raise SystemExit("Set AGENTPUBLISH_API to the issuing HTTPS API base (or loopback for local tests).")
    key = os.environ["AGENTPUBLISH_API_KEY"]
    if not re.fullmatch(r"af_[A-Za-z0-9_-]{43}", key):
        raise SystemExit("Load the scoped personal credential into AGENTPUBLISH_API_KEY without whitespace.")
    request = Request(base + path, data=payload, headers={
        "Authorization": "Bearer " + key,
        "Content-Type": "application/json",
    })
    opener = build_opener(NoRedirect())
    for attempt in range(2):
        try:
            with opener.open(request, timeout=20) as response:
                return json.load(response)
        except HTTPError as error:
            if error.code in (502, 503, 504):
                error.close()
                if not attempt:
                    continue
                raise SystemExit("The gateway did not confirm the outcome. Resume with the same run ID and saved report.")
            try:
                code = json.load(error)["error"]["code"]
            except (ValueError, KeyError, TypeError):
                code = "request_failed"
            if code == "idempotency_conflict":
                raise SystemExit("This run ID already identifies different content. Retry with the original saved report. Use a new ID for a new report.")
            if error.code == 401:
                raise SystemExit("Check the issuing API and the runtime's credential. Reconnect if it expired or was revoked.")
            raise SystemExit(f"AgentPublish returned HTTP {error.code} ({code}).")
        except (TimeoutError, URLError, http.client.RemoteDisconnected, http.client.IncompleteRead,
                ConnectionResetError) as error:
            # The server may already have accepted the request. Retry the same bytes.
            if attempt or (isinstance(error, URLError) and not isinstance(error.reason, (socket.timeout, ConnectionError))):
                raise SystemExit("No complete response. Resume with the same run ID and saved report, or check the saved message ID.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    send = actions.add_parser("send", help="submit one completed daily report")
    send.add_argument("run_id", help="scheduler's stable logical run ID, e.g. 2026-12-10")
    send.add_argument("markdown", type=Path, help="immutable Markdown saved for this run")
    test = actions.add_parser("test", help="explicit sample email to the approved owner")
    test.add_argument("run_id", help="reuse this test ID if the result is uncertain")
    actions.add_parser("receipt").add_argument("message_id")
    args = parser.parse_args()
    if args.action == "receipt":
        result = call("/v1/posts/" + quote(args.message_id, safe="") + "/delivery-status")
        print(json.dumps({field: result[field] for field in ("message_id", "status", "provider_confirmation")}))
        return
    if args.action == "test":
        payload = {"subject": "Test send from Reddit Research Digest", "content": "Sample digest from the scheduled runtime.",
                   "test": True, "idempotency_key": "reddit-test-" + args.run_id}
    else:
        payload = {"subject": "Reddit Research Digest · " + args.run_id, "content": args.markdown.read_text(encoding="utf-8"),
                   "format": "markdown", "idempotency_key": "reddit-daily-" + args.run_id}
    accepted = call("/v1/email/send", json.dumps(payload).encode())
    print(accepted["message_id"], flush=True)


if __name__ == "__main__":
    try:
        main()
    except KeyError as error:
        sys.exit(f"Missing setting or response field {error}.")
