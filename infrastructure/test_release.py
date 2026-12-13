"""Exercise release guardrails without an AWS session."""

import os
import unittest
from pathlib import Path
from unittest.mock import patch
import json

import release


class ReleaseTests(unittest.TestCase):
    def test_rejects_missing_and_wrong_configuration(self):
        for config in ("", "{}", '{"stage":"dev"}', json.dumps({
            "stage": "prod", "region": "us-east-1", "emailMode": "live",
            "webDomain": "agentpublish.ai", "apiDomain": "api.agentpublish.ai",
        })):
            with self.subTest(config=config), self.assertRaises(SystemExit):
                release.settings(config)

    def run_mode(self, mode, origin=release.ORIGIN):
        def fake_run(label, command):
            if "--outputs-file" in command:
                target = Path(command[command.index("--outputs-file") + 1])
                target.write_text(json.dumps({release.STACK: {"PublicOrigin": origin, "AmplifyBranch": "prod"}}))
            return ""

        with patch("sys.argv", ["release.py", mode]), patch.object(os, "umask"), \
                patch.object(release, "settings"), patch.object(release, "synth"), \
                patch.object(release, "run", side_effect=fake_run) as calls, \
                patch.object(release, "verify_release") as verify:
            release.main()
        return [call.args[1] for call in calls.call_args_list], verify

    def test_preview_never_publishes(self):
        commands, verify = self.run_mode("Preview")
        self.assertEqual(len(commands), 1)
        self.assertIn("diff", commands[0])
        self.assertIn("--no-change-set", commands[0])
        verify.assert_not_called()

    def test_deploy_checks_destination_and_verifies(self):
        with self.assertRaisesRegex(SystemExit, "Unexpected Amplify"):
            self.run_mode("Deploy", "https://example.test")
        commands, verify = self.run_mode("Deploy")
        self.assertIn("deploy", commands[1])
        self.assertIn("AgentPublish-prod", commands[1])
        self.assertIn("infrastructure/publish-site.py", commands[2])
        verify.assert_called_once()


if __name__ == "__main__":
    unittest.main()
