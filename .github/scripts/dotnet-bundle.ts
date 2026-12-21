import { legs } from './dotnet-matrix'

type Manifest = Record<string, Record<string, string>>

// Store identical assemblies once across test outputs, preserving satellite and native paths.
export async function pack(bin: string, bundle: string, projects: string[]) {
  const manifest: Manifest = {}
  const seen = new Set<string>()
  for (const project of projects) {
    const root = `${bin}/${project}/release`
    const files: Record<string, string> = {}
    for await (const name of new Bun.Glob('**/*').scan({ cwd: root, dot: true, onlyFiles: true })) {
      const file = Bun.file(`${root}/${name}`)
      const key = Bun.SHA256.hash(await file.arrayBuffer(), 'hex')
      if (!seen.has(key)) {
        await Bun.write(`${bundle}/files/${key}`, file)
        seen.add(key)
      }
      files[name.replaceAll('\\', '/')] = key
    }
    if (!Object.keys(files).length) throw new Error(`Empty output for ${project}`)
    manifest[project] = files
  }
  console.log(`Packed ${Object.values(manifest).reduce((n, m) => n + Object.keys(m).length, 0)} files as ${seen.size} unique files`)
  await Bun.write(`${bundle}/manifest.json`, JSON.stringify(manifest))
}

export async function unpack(bin: string, bundle: string, project: string) {
  const manifest: Manifest = await Bun.file(`${bundle}/manifest.json`).json()
  for (const [name, key] of Object.entries(manifest[project])) {
    if (name.startsWith('/') || name.includes('\\') || name.split('/').includes('..') || !/^[a-f0-9]{64}$/.test(key))
      throw new Error('Invalid bundle entry')
    await Bun.write(`${bin}/${project}/release/${name}`, Bun.file(`${bundle}/files/${key}`))
  }
}

if (import.meta.main) {
  if (Bun.argv[2] === 'pack') {
    await pack('artifacts/bin', 'server-build', [...new Set(legs.map(l => l.project))])
    const lock = await Bun.file('Tests/Application.UnitTests/packages.lock.json').json()
    const version = lock.dependencies['net11.0']['coverlet.collector'].resolved
    const root = `${Bun.env.NUGET_PACKAGES || Bun.env.HOME + '/.nuget/packages'}/coverlet.collector/${version}/build/net10.0`
    if (!await Bun.file(`${root}/coverlet.collector.dll`).exists()) throw new Error('Missing collector')
    for await (const name of new Bun.Glob('**/*').scan({ cwd: root, onlyFiles: true }))
      await Bun.write(`server-build/collector/${name}`, Bun.file(`${root}/${name}`))
  } else {
    const leg = legs.find(l => l.name === Bun.env.LEG)
    if (!leg) throw new Error('Unknown matrix leg')
    await unpack('artifacts/bin', 'server-build', leg.project)
  }
}
