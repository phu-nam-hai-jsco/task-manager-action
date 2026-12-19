const suites = ['Unit', 'Integration', 'Functional', 'E2E', 'Acceptance'] as const
type Suite = typeof suites[number]
type Project = { suite: Suite; name: string; path: string }
type Result = { passed: number; skipped: number; failed: string[]; error?: string }

export function parseTrx(xml: string): Result {
  const result: Result = { passed: 0, skipped: 0, failed: [] }
  // VSTest writes double-quoted attributes and XML-escapes test names.
  if (!xml.includes('</TestRun>')) throw new Error('Incomplete TRX')
  for (const [tag] of xml.matchAll(/<UnitTestResult\s[^>]*>/g)) {
    const outcome = /\boutcome="([^"]+)"/.exec(tag)?.[1]
    if (outcome === 'Passed') result.passed++
    else if (outcome === 'NotExecuted') result.skipped++
    else result.failed.push(/\btestName="([^"]*)"/.exec(tag)?.[1] ?? 'Unknown test')
  }
  if (!result.passed && !result.failed.length) result.error = 'No tests executed'
  return result
}

export async function parallel<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid DOTNET_TEST_WORKERS')
  const results: R[] = []
  let next = 0
  async function worker() {
    while (next < items.length) {
      const index = next++
      results[index] = await run(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(items.length, limit) }, worker))
  return results
}

async function runProject({ name, path, suite }: Project): Promise<Result> {
  const directory = `${process.cwd()}/coverage/${suite}/${name}`
  const trx = Bun.file(`${directory}/results.trx`)
  try {
    if (await trx.exists()) await trx.delete()
    console.log(`Starting ${name}`)
    const child = Bun.spawn([
      'dotnet', 'test', path, '--no-build', '-c', 'Release',
      '--logger', 'trx;LogFileName=results.trx', '--collect:XPlat Code Coverage',
      '--results-directory', directory,
    ], { stdout: 'pipe', stderr: 'pipe' })
    const [code, stdout, stderr] = await Promise.all([
      child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
    ])
    console.log(`::group::${name}\n${stdout}\n${stderr}\n::endgroup::`)
    const result = parseTrx(await trx.text())
    if (code !== 0 && !result.failed.length) result.error = `dotnet test exited with ${code}`
    return result
  } catch (error) {
    return { passed: 0, skipped: 0, failed: [], error: String(error) }
  }
}

export function report(projects: Project[], results: Result[]) {
  const rows = ['### .NET test suites', '', '| Suite | Result | Passed | Failed | Skipped |',
    '| --- | --- | ---: | ---: | ---: |']
  const errors: string[] = []
  for (const suite of suites) {
    const before = errors.length
    let passed = 0, skipped = 0, failed = 0
    if (!projects.some(p => p.suite === suite)) errors.push(`${suite}: no project found`)
    projects.forEach((project, index) => {
      if (project.suite !== suite) return
      const result = results[index]
      passed += result.passed
      skipped += result.skipped
      failed += result.failed.length
      if (result.error) errors.push(`${project.name}: ${Bun.escapeHTML(result.error)}`)
      for (const name of result.failed) errors.push(`${project.name}: ${name.replaceAll('<', '&lt;')}`)
    })
    const status = errors.length === before ? '✅ Passed' : '❌ Failed'
    rows.push(`| ${suite} | ${status} | ${passed} | ${failed} | ${skipped} |`)
  }
  if (errors.length) rows.push('', '<details><summary>Failures (first 20)</summary>', '', '<pre>',
    ...errors.slice(0, 20).map(e => e.slice(0, 240)), '</pre></details>')
  return { body: rows.join('\n') + '\n\n', failed: errors.length > 0 }
}

if (import.meta.main) {
  const projects: Project[] = []
  for (const suite of suites) {
    const glob = new Bun.Glob(`Tests/*.${suite}Tests/*.csproj`)
    for await (const path of glob.scan('.')) {
      const name = path.split(/[\\/]/).pop()!.replace(/\.csproj$/, '')
      projects.push({ suite, path, name })
    }
  }
  // Start the longest suite first. Each project has its own build output and TRX folder.
  projects.sort((a, b) => Number(b.name === 'Application.UnitTests') - Number(a.name === 'Application.UnitTests'))
  const results = await parallel(projects, Number(Bun.env.DOTNET_TEST_WORKERS ?? 4), runProject)
  const { body, failed } = report(projects, results)
  await Bun.write('dotnet-results.md', body)
  if (Bun.env.GITHUB_STEP_SUMMARY) await Bun.write(Bun.env.GITHUB_STEP_SUMMARY, body)
  if (failed) process.exitCode = 1
}
