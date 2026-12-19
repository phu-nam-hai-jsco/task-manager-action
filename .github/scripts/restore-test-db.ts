// Restore private data without exposing it to server code, runner logs or artifacts.
const image = 'mariadb:12.3.3'
const api = 'https://api.github.com/repos/phu-nam-hai-jsco/task-manager-database'
const service = Bun.env.MARIADB_SERVICE
if (!service || !Bun.env.BACKUP_TOKEN) throw new Error('Missing database service or read token')

async function github(path: string, media = 'json') {
  const response = await fetch(api + path, {
    headers: { Authorization: `Bearer ${Bun.env.BACKUP_TOKEN}`, Accept: `application/vnd.github.${media}+json` },
  })
  if (!response.ok) throw new Error(`Backup access failed: HTTP ${response.status}`)
  return response
}

async function docker(args: string[], input?: Uint8Array) {
  const proc = Bun.spawn(['docker', ...args], {
    stdin: input ?? 'ignore', stdout: 'pipe', stderr: 'ignore',
    env: { PATH: Bun.env.PATH, HOME: Bun.env.HOME },
  })
  const [code, bytes] = await Promise.all([proc.exited, new Response(proc.stdout).bytes()])
  // MariaDB error output may contain the offending SQL and private row values.
  if (code !== 0) throw new Error(`Database operation failed: ${args[0]} (exit ${code})`)
  return bytes
}

const files: { name: string; sha: string }[] = await (await github('/contents/test/backup?ref=main')).json()
const backup = files.filter(f => /^backup-\d{8}-\d{6}\.sql(\.gz)?$/.test(f.name))
  .sort((a, b) => b.name.localeCompare(a.name))[0]
if (!backup) throw new Error('No SQL backup found')
const blob = await (await github('/git/blobs/' + backup.sha, 'raw')).bytes()
const data = backup.name.endsWith('.gz') ? Bun.gunzipSync(blob) : blob
const name = 'qlcv-restore-' + crypto.randomUUID()
const exec = ['exec', '-i', name]
const sql = [...exec, 'mariadb', '-uroot', '--batch', '--skip-column-names', 'snapshot']
const encode = (s: string) => new TextEncoder().encode(s)
const decode = (b: Uint8Array) => new TextDecoder().decode(b).trim()

try {
  await docker(['run', '-d', '--name', name, '--network', 'none', '--log-driver', 'none',
    '--tmpfs', '/var/lib/mysql:rw,size=1g', '-e', 'MARIADB_ALLOW_EMPTY_ROOT_PASSWORD=1',
    '-e', 'MARIADB_DATABASE=snapshot', image])
  for (let i = 0; ; i++) {
    try {
      await docker(['exec', name, 'healthcheck.sh', '--connect', '--innodb_initialized'])
      break
    } catch {
      if (i >= 60) throw new Error('Isolated MariaDB startup timed out')
      await Bun.sleep(1000)
    }
  }
  await docker(sql, data)
  const check = await docker(sql, encode(`
    SELECT VERSION() LIKE '12.3.3-MariaDB%'
      AND EXISTS (SELECT 1 FROM company_task t JOIN companies c ON c.id = t.company_id)
      AND EXISTS (SELECT 1 FROM audit_logs)
      AND EXISTS (SELECT 1 FROM _prisma_migrations WHERE finished_at IS NOT NULL);
  `))
  if (decode(check) !== '1') throw new Error('Restored database checks failed')
  const schema = await docker([...exec, 'mariadb-dump', '-uroot', '--no-data', '--skip-triggers',
    '--skip-add-drop-table', 'snapshot'])
  const target = ['exec', '-i', '-e', 'MYSQL_PWD=ci_test', service, 'mariadb', '-uqlcv', '-N', 'qlcv_test']
  await docker(target, schema)
  const clean = await docker(target, encode('SELECT NOT EXISTS (SELECT 1 FROM audit_logs) AND NOT EXISTS (SELECT 1 FROM company_task);'))
  if (decode(clean) !== '1') throw new Error('Expected an empty test schema')
  console.log(`MariaDB 12.3.3: ${backup.name} verified (company tasks, audit, migrations). Schema imported without rows.`)
} finally {
  await docker(['rm', '-f', name])
}
