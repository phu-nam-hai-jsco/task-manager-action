import os
from pathlib import Path
import runpy
from subprocess import CompletedProcess
import tempfile
import unittest
from unittest.mock import patch


runner = runpy.run_path(str(Path(__file__).with_name("dotnet-tests.py")))


class DotnetReportTests(unittest.TestCase):
    def test_failed_and_empty_projects_do_not_hide_later_suites(self):
        def run(command):
            folder = Path(command[-1])
            results = {
                "Unit": '<UnitTestResult outcome="Failed" testName="a &lt; b"/>',
                "Functional": "",
                "Integration": '<UnitTestResult outcome="NotExecuted"/>',
            }.get(folder.parent.name, "")
            if folder.parent.name != "Functional":
                results += '<UnitTestResult outcome="Passed"/>'
            (folder / "results.trx").write_text(
                f'<TestRun xmlns="urn:trx"><Results>{results}</Results></TestRun>'
            )
            return CompletedProcess(command, 0)

        with tempfile.TemporaryDirectory() as temp:
            old = Path.cwd()
            try:
                os.chdir(temp)
                for suite in runner["SUITES"]:
                    project = Path(f"Tests/Server.{suite}Tests/Server.{suite}Tests.csproj")
                    project.parent.mkdir(parents=True)
                    project.touch()
                with patch.dict(os.environ, GITHUB_STEP_SUMMARY="summary.md"), \
                        patch("subprocess.run", side_effect=run):
                    self.assertEqual(runner["main"](), 1)
                report = Path("summary.md").read_text(encoding="utf-8")
                self.assertIn("a &lt; b", report)
                self.assertIn("| Unit | ❌ Failed | 1 | 1 | 0 |", report)
                self.assertIn("| Integration | ✅ Passed | 1 | 0 | 1 |", report)
                self.assertIn("| Functional | ❌ Failed", report)
                self.assertIn("| Acceptance | ✅ Passed", report)
            finally:
                os.chdir(old)


if __name__ == "__main__":
    unittest.main()
