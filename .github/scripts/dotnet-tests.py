"""Run the server projects independently so one failure never hides another suite."""
import html
import os
from pathlib import Path
import subprocess
import sys
import xml.etree.ElementTree as ET


SUITES = ("Unit", "Integration", "Functional", "E2E", "Acceptance")


def read_results(path):
    root = ET.parse(path).getroot()
    results = root.findall("./{*}Results/{*}UnitTestResult")
    passed = sum(r.get("outcome") == "Passed" for r in results)
    skipped = sum(r.get("outcome") == "NotExecuted" for r in results)
    failed = [r.get("testName", "?") for r in results
              if r.get("outcome") not in ("Passed", "NotExecuted")]
    return passed, skipped, failed


def main():
    report = ["### .NET test suites", "",
              "| Suite | Result | Passed | Failed | Skipped |",
              "| --- | --- | ---: | ---: | ---: |"]
    errors = []
    for suite in SUITES:
        projects = sorted(Path("Tests").glob(f"*.{suite}Tests/*.csproj"))
        passed = skipped = failed = 0
        before = len(errors)
        if not projects:
            errors.append(f"{suite}: no project found")
        for project in projects:
            folder = Path("coverage") / suite / project.stem
            folder.mkdir(parents=True, exist_ok=True)
            trx = folder / "results.trx"
            trx.unlink(missing_ok=True)
            print(f"::group::{project.stem}", flush=True)
            result = subprocess.run([
                "dotnet", "test", str(project), "--no-build", "-c", "Release",
                "--logger", "trx;LogFileName=results.trx",
                "--collect:XPlat Code Coverage", "--results-directory", str(folder.resolve())
            ])
            print("::endgroup::", flush=True)
            try:
                ok, ignored, failures = read_results(trx)
            except (OSError, ET.ParseError):
                errors.append(f"{project.stem}: missing or invalid TRX")
                continue
            passed += ok
            skipped += ignored
            failed += len(failures)
            errors.extend(f"{project.stem}: {name}" for name in failures)
            if not failures and (result.returncode or not ok):
                errors.append(f"{project.stem}: runner failed or no tests executed")
        status = "✅ Passed" if len(errors) == before else "❌ Failed"
        report.append(f"| {suite} | {status} | {passed} | {failed} | {skipped} |")
    if errors:
        report.extend(["", "<details><summary>Failures (first 20)</summary>", "", "<pre>"])
        report.extend(html.escape(name[:240]) for name in errors[:20])
        report.append("</pre></details>")
    body = "\n".join(report) + "\n\n"
    Path("dotnet-results.md").write_text(body, encoding="utf-8")
    if "GITHUB_STEP_SUMMARY" in os.environ:
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
            summary.write(body)
    return int(bool(errors))


if __name__ == "__main__":
    sys.exit(main())
