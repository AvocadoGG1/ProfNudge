import contextlib
import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import publish_cws


class PublishTest(unittest.TestCase):
    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        temp = stack.enter_context(tempfile.TemporaryDirectory())
        self.archive = Path(temp) / "profnudge-0.2.1-chrome.zip"
        self.archive.write_bytes(b"example ZIP payload")
        self.creds = {"publisher_id": "example-publisher", "item_id": "example-item"}
        self.load_credentials = stack.enter_context(patch.object(publish_cws, "load_credentials", return_value=self.creds))
        self.build = stack.enter_context(patch.object(publish_cws, "build", return_value=self.archive))
        self.token = stack.enter_context(patch.object(publish_cws, "access_token", return_value="fake-token"))
        self.request = stack.enter_context(patch.object(publish_cws, "request"))
        stack.enter_context(patch.object(publish_cws.time, "sleep"))
        self.stdout = stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
        stack.enter_context(contextlib.redirect_stderr(io.StringIO()))

    def run_cli(self, *args):
        with patch("sys.argv", ["publish_cws.py", *args]):
            publish_cws.main()

    def test_dry_runs_build_without_credentials_or_store_calls(self):
        self.run_cli("upload", "--dry-run")
        self.assertIn("would upload as a draft", self.stdout.getvalue())
        self.run_cli("upload", "--dry-run", "--submit")
        self.assertIn("would upload and submit for review", self.stdout.getvalue())
        self.assertEqual(self.build.call_count, 2)
        self.load_credentials.assert_not_called()
        self.token.assert_not_called()
        self.request.assert_not_called()

    def test_submit_requires_full_flag_on_upload(self):
        for args in [("upload", "--sub"), ("build", "--submit"), ("status", "--dry-run")]:
            with self.subTest(args=args), self.assertRaises(SystemExit) as error:
                self.run_cli(*args)
            self.assertEqual(error.exception.code, 2)
        self.build.assert_not_called()
        self.load_credentials.assert_not_called()
        self.request.assert_not_called()

    def test_default_upload_only_creates_a_draft(self):
        self.request.return_value = {"uploadState": "SUCCEEDED", "crxVersion": "0.2.1"}
        self.run_cli("upload")
        self.request.assert_called_once_with(
            "POST", f"{publish_cws.API}/upload/v2/publishers/example-publisher/items/example-item:upload",
            "fake-token", data=self.archive.read_bytes(), content_type="application/zip",
        )
        self.assertIn("Draft ready", self.stdout.getvalue())

    def test_explicit_submit_waits_for_successful_upload(self):
        self.request.side_effect = [
            {"uploadState": "IN_PROGRESS"},
            {"lastAsyncUploadState": "SUCCEEDED"},
            {"state": "PENDING_REVIEW"},
        ]
        self.run_cli("upload", "--submit")
        self.assertEqual(
            [call.args[1].rsplit(":", 1)[-1] for call in self.request.call_args_list],
            ["upload", "fetchStatus", "publish"],
        )

    def test_failed_async_upload_never_submits(self):
        self.request.side_effect = [
            {"uploadState": "IN_PROGRESS"},
            {"lastAsyncUploadState": "FAILED"},
        ]
        with self.assertRaisesRegex(SystemExit, "FAILED"):
            self.run_cli("upload", "--submit")
        self.assertEqual(self.request.call_count, 2)
