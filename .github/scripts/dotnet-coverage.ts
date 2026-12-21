const suites = ['Unit', 'Integration', 'Functional', 'E2E', 'Acceptance']
const root = 'coverage/merged'

async function run(cmd: string[], env = Bun.env) {
  const child = Bun.spawn(cmd, { env, stdout: 'inherit', stderr: 'inherit' })
  if (await child.exited !== 0) throw new Error(`${cmd[0]} failed`)
}

async function merge(suite: string) {
  const source = suite ? `coverage/${suite}` : 'coverage'
  const target = suite ? `${root}/${suite}` : root
  const pattern = `${source}/**/coverage.cobertura.xml`
  if (!new Bun.Glob(pattern).scanSync('.').next().value) {
    if (!suite) throw new Error('No coverage files')
    return `| ${suite} | — | — | — | — |\n`
  }
  await run(['reportgenerator', `-reports:${pattern}`, `-targetdir:${target}`, '-reporttypes:Cobertura',
    '-filefilters:-*/artifacts/obj/*;-*/obj/*'])
  if (!suite) return ''
  const row = `coverage/${suite}.md`
  await run(['bun', `${import.meta.dir}/coverage-summary.ts`], {
    ...Bun.env, COVERAGE_XML: `${target}/Cobertura.xml`, REPORT_TITLE: `${suite} Coverage`,
    ROW_LABEL: suite, OUTPUT_ROW: row, OUTPUT_MD: `${target}/report.md`,
    GITHUB_STEP_SUMMARY: '', GITHUB_OUTPUT: '',
  })
  return Bun.file(row).text()
}

const rows = await Promise.all(['', ...suites].map(merge))
const table = '### Coverage by suite\n\n| Suite | Lines | Functions | Branches | Files ≥ 80% |\n| --- | --- | --- | --- | --- |\n' + rows.join('')
await Bun.write('suite-coverage.md', table)
if (Bun.env.GITHUB_STEP_SUMMARY) await Bun.write(Bun.env.GITHUB_STEP_SUMMARY, table)
