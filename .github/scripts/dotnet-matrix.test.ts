import { expect, test } from 'bun:test'
import { legs, summarize } from './dotnet-matrix'

test('matrix gives each project and shard a unique artifact', () => {
  expect(new Set(legs.map(l => l.project)).size).toBe(8)
  expect(new Set(legs.map(l => l.name)).size).toBe(11)
  expect(legs.filter(l => l.project !== 'Application.UnitTests').every(l => !l.filter)).toBe(true)
})

test('application filters are disjoint and include future namespaces', () => {
  const filters = legs.filter(l => l.project === 'Application.UnitTests').map(l => l.filter)
  expect(filters).toHaveLength(4)
  const included = filters.slice(0, -1).flatMap(f => f.split('|'))
  expect(new Set(included).size).toBe(included.length)
  expect(filters.at(-1)).toBe(included.map(f => f.replace('~', '!~')).join('&'))
  for (const a of included) {
    expect(included.some(b => b !== a && b.startsWith(a))).toBe(false)
  }
})

test('missing artifacts fail the report and preserve all five rows', async () => {
  const { failed, body } = await summarize('absent-' + crypto.randomUUID())
  expect(failed).toBe(true)
  expect(body).toContain('Application.UnitTests-4: Missing')
  expect(body.match(/❌ Failed/g)).toHaveLength(5)
})
