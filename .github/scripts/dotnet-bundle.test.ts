import { test, expect } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pack, unpack } from './dotnet-bundle'

test('shared binaries stored once and only requested project extracted', async () => {
  const root = await mkdtemp(join(tmpdir(), 'test-bundle-'))
  try {
    for (const project of ['A', 'B']) {
      await Bun.write(`${root}/bin/${project}/release/nested/lib.dll`, 'same')
      await Bun.write(`${root}/bin/${project}/release/test.dll`, project)
    }
    await pack(`${root}/bin`, `${root}/build`, ['A', 'B'])
    expect([...new Bun.Glob('*').scanSync(`${root}/build/files`)]).toHaveLength(3)
    await unpack(`${root}/out`, `${root}/build`, 'B')
    expect(await Bun.file(`${root}/out/B/release/test.dll`).text()).toBe('B')
    expect(await Bun.file(`${root}/out/B/release/nested/lib.dll`).text()).toBe('same')
    expect(await Bun.file(`${root}/out/A/release/test.dll`).exists()).toBe(false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
