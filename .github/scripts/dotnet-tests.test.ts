import { expect, test } from 'bun:test'
import { parallel, parseTrx, report } from './dotnet-tests'

test('limits concurrency while preserving result order', async () => {
  let running = 0
  let peak = 0
  const results = await parallel([20, 5, 1, 2], 2, async delay => {
    peak = Math.max(peak, ++running)
    await Bun.sleep(delay)
    running--
    return delay
  })
  expect(peak).toBe(2)
  expect(results).toEqual([20, 5, 1, 2])
})

test('counts VSTest outcomes and keeps later suites after a failure', () => {
  const result = parseTrx(`<TestRun><Results>
    <UnitTestResult outcome="Passed" />
    <UnitTestResult testName="a &lt; b" outcome="Failed" />
    <UnitTestResult outcome="NotExecuted" />
  </Results></TestRun>`)
  const summary = report([
    { suite: 'Unit', name: 'Api.UnitTests', path: '' },
    { suite: 'Acceptance', name: 'Web.AcceptanceTests', path: '' },
  ], [result, { passed: 3, skipped: 0, failed: [] }])
  expect(summary.failed).toBe(true)
  expect(summary.body).toContain('| Unit | ❌ Failed | 1 | 1 | 1 |')
  expect(summary.body).toContain('a &lt; b')
  expect(summary.body).toContain('| Acceptance | ✅ Passed | 3 | 0 | 0 |')
  expect(summary.body).toContain('Functional: no project found')
})

test('rejects truncated and empty results', () => {
  expect(() => parseTrx('<TestRun>')).toThrow()
  expect(parseTrx('<TestRun></TestRun>').error).toBeDefined()
})
