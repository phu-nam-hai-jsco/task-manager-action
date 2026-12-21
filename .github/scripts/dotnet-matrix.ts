import { parseTrx, report } from './dotnet-tests'

const projects = [
  'Application.UnitTests', 'Api.UnitTests', 'Domain.UnitTests', 'Scheduling.UnitTests',
  'Infrastructure.IntegrationTests', 'Application.FunctionalTests', 'Api.E2ETests', 'Web.AcceptanceTests',
] as const

// Partition by namespace. The last shard also picks up new or unconventional namespaces.
const groups = [
  ['ZaloBots', 'Users', 'Auth', 'Home'],
  ['Scheduler', 'ScheduledJobs', 'Reminders', 'UpcomingReminders', 'OverdueReminders'],
  ['CompanyTasks', 'Companies', 'Common', 'Infrastructure', 'WorkbookSync'],
]
const prefix = 'FullyQualifiedName~QuanLyCongViec.Application.UnitTests.'
const filters = groups.map(group => group.map(n => prefix + n + '.').join('|'))
filters.push(groups.flat().map(n => prefix.replace('~', '!~') + n + '.').join('&'))

export const legs = projects.flatMap(project => {
  const suite = project.split('.')[1].replace(/Tests$/, '') as Parameters<typeof report>[0][number]['suite']
  const path = `Tests/${project}/${project}.csproj`
  return (project === 'Application.UnitTests' ? filters : ['']).map((filter, i) => ({
    project, suite, path, filter, name: filter ? `${project}-${i + 1}` : project,
  }))
})

export async function summarize(root = 'coverage') {
  const results = await Promise.all(legs.map(async leg => {
    const dir = `${root}/${leg.suite}/${leg.name}`
    try {
      const result = parseTrx(await Bun.file(`${dir}/results.trx`).text())
      if (!await Bun.file(`${dir}/success`).exists() && !result.failed.length)
        result.error = 'Runner failed or coverage missing'
      return result
    } catch {
      return { passed: 0, skipped: 0, failed: [], error: 'Missing or incomplete TRX' }
    }
  }))
  return report(legs, results)
}

if (import.meta.main) {
  const mode = Bun.argv[2]
  if (mode === 'plan') {
    const paths = new Set(legs.map(l => l.path))
    for (const path of new Bun.Glob('Tests/*Tests/*.csproj').scanSync('.')) {
      if (!paths.has(path.replaceAll('\\', '/'))) throw new Error(`Add ${path} to the test matrix`)
    }
    await Bun.write(Bun.env.GITHUB_OUTPUT!, `matrix=${JSON.stringify({ include: legs })}\n`)
  } else if (mode === 'run') {
    const leg = legs.find(l => l.name === Bun.env.LEG)
    if (!leg) throw new Error('Unknown matrix leg')
    const directory = `${process.cwd()}/coverage/${leg.suite}/${leg.name}`
    const child = Bun.spawn([
      'dotnet', 'vstest', `artifacts/bin/${leg.project}/release/QuanLyCongViec.${leg.project}.dll`,
      '--TestAdapterPath:server-build/collector',
      ...(leg.filter ? [`--TestCaseFilter:${leg.filter}`] : []),
      '--Logger:trx;LogFileName=results.trx', '--Collect:XPlat Code Coverage',
      `--ResultsDirectory:${directory}`,
    ], { stdout: 'inherit', stderr: 'inherit' })
    if (await child.exited !== 0) throw new Error(`${leg.name} failed`)
    const result = parseTrx(await Bun.file(`${directory}/results.trx`).text())
    if (result.error || result.failed.length) throw new Error(result.error ?? 'Failed tests')
    if (!new Bun.Glob('**/coverage.cobertura.xml').scanSync(directory).next().value)
      throw new Error('Missing coverage')
    await Bun.write(`${directory}/success`, 'ok')
  } else if (mode === 'report') {
    const { body, failed } = await summarize()
    await Bun.write('dotnet-results.md', body)
    if (Bun.env.GITHUB_STEP_SUMMARY) await Bun.write(Bun.env.GITHUB_STEP_SUMMARY, body)
    if (failed) process.exitCode = 1
  } else throw new Error('Expected plan, run or report')
}
