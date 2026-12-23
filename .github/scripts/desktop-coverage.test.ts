import { expect, test } from 'bun:test'
import { ignoreArgs, suitesOf, table } from './desktop-coverage'

const target = (name: string, kind = 'test') => ({ name, kind: [kind] })

test('orders the suites and ignores other targets and crates', () => {
  const targets = ['acceptance', 'zeta', 'unit', 'functional', 'integration'].map((name) => target(name))
  expect(
    suitesOf({
      packages: [
        { name: 'desktop-auth', targets: [target('other')] },
        { name: 'work-management', targets: [target('app', 'lib'), ...targets] },
      ],
    }),
  ).toEqual(['unit', 'integration', 'functional', 'acceptance', 'zeta'])
})

test('joins ignore patterns without comments and CRLF', () => {
  expect(ignoreArgs('# lý do\r\nsrc/main\\.rs$\r\n\r\nwebview2\\.rs$\r\n')).toEqual([
    '--ignore-filename-regex',
    'src/main\\.rs$|webview2\\.rs$',
  ])
  expect(ignoreArgs('# trống\n')).toEqual([])
})

test('keeps a suite without data in the table', () => {
  const body = table([{ name: 'unit', row: '| Unit | 🟢 1% | 2% | 3% | 1 / 2 |\n' }, { name: 'acceptance' }, { name: 'core' }])
  expect(body).toContain('| Unit | 🟢 1% | 2% | 3% | 1 / 2 |\n| Acceptance | — | — | — | — |\n| `core` | — | — | — | — |')
})
