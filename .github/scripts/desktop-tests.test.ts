import { expect, test } from 'bun:test'
import { parseCargoTest, report } from './desktop-tests'

const LOG = [
  '   Compiling app v3.12.0',
  '\x1b[1m\x1b[92m     Running\x1b[0m unittests src\\main.rs (artifacts\\target\\debug\\deps\\work_management.exe)',
  'test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s',
  '\x1b[1m\x1b[92m     Running\x1b[0m tests\\suite_core.rs (artifacts\\target\\debug\\deps\\core-1.exe)',
  'test crypt_tests::should_seal ... ok',
  'test result: \x1b[32mok\x1b[0m. 12 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.10s',
  '     Running tests/suite_invoice.rs (artifacts/target/debug/deps/invoice-1)',
  'test invoice_tests::should_escape_<b> ... FAILED',
  'test result: FAILED. 3 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.10s',
  '   Doc-tests app',
  'test result: ok. 9 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s',
].join('\r\n')

test('counts each suite and ignores unit binaries and doc tests', () => {
  expect(parseCargoTest(LOG)).toEqual([
    { name: 'core', passed: 12, failed: [], skipped: 1, finished: true },
    { name: 'invoice', passed: 3, failed: ['invoice_tests::should_escape_<b>'], skipped: 0, finished: true },
  ])
})

test('reports suites with escaped failure names', () => {
  const body = report(parseCargoTest(LOG))
  expect(body).toContain('| `core` | ✅ Passed | 12 | 0 | 1 |')
  expect(body).toContain('| `invoice` | ❌ Failed | 3 | 1 | 0 |')
  expect(body).toContain('invoice: invoice_tests::should_escape_&lt;b&gt;')
})

test('keeps the failed count when a test name cannot be read', () => {
  const [suite] = parseCargoTest(
    'Running tests/suite_app.rs (x)\ntest result: FAILED. 1 passed; 2 failed; 0 ignored; 0 measured',
  )
  expect(suite.failed).toHaveLength(2)
})

test('shows a crashed suite and a run without any suite', () => {
  expect(report(parseCargoTest('Running tests/suite_app.rs (x)\ntest a ... ok'))).toContain('| `app` | 💥 Dừng giữa chừng |')
  expect(report(parseCargoTest('error: could not compile `app`'))).toContain('Không suite nào chạy')
})
