/**
 * Coverage theo bộ test của repo desktop (chạy từ thư mục gốc repo desktop).
 *
 *   bun desktop-coverage.ts        mọi `[[test]]` của crate gốc: một dòng mỗi bộ + tổng
 *   bun desktop-coverage.ts e2e    exe E2E đã build có đo đạc (`.profraw` do app ghi lúc thoát)
 *
 * Tên bộ lấy từ `cargo metadata` nên branch cũ (suite theo crate) và bộ mới đều chạy được.
 * Mỗi bộ được tính trên cùng tập mã nguồn (mọi binary test đều được build trước) nên so sánh được với nhau
 * và với tổng; tổng gộp dữ liệu thô của các bộ, không phải trung bình.
 *
 * Kết quả ở `coverage/`: `<bộ>.xml`, `<bộ>.md` (chi tiết), `row-<bộ>.md` (dòng bảng tổng quan).
 */
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'

const LABELS: Record<string, string> = {
  unit: 'Unit',
  integration: 'Integration',
  functional: 'Functional',
  acceptance: 'Acceptance',
  total: '**Tổng**',
  e2e: 'E2E',
}
const ORDER = Object.keys(LABELS)

type Metadata = {
  target_directory: string
  packages: { name: string; targets: { name: string; kind: string[] }[] }[]
}

/** Bộ test của crate gốc, theo thứ tự Unit → Acceptance; tên lạ xếp sau. */
export function suitesOf(metadata: Pick<Metadata, 'packages'>): string[] {
  const rank = (name: string) => (ORDER.includes(name) ? ORDER.indexOf(name) : ORDER.length)
  return metadata.packages
    .filter(({ name }) => name === 'work-management')
    .flatMap(({ targets }) => targets.filter(({ kind }) => kind.includes('test')).map(({ name }) => name))
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}

/** `coverage-ignore.txt`: mỗi dòng một regex đường dẫn, `#` là chú thích. */
export function ignoreArgs(text: string): string[] {
  const patterns = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
  return patterns.length ? ['--ignore-filename-regex', patterns.join('|')] : []
}

/** Bảng tổng quan; bộ không có số liệu vẫn hiện "—" để không lẫn với bộ bị quên. */
export function table(rows: { name: string; row?: string }[]): string {
  return [
    '### 📊 Coverage theo bộ test',
    '',
    '| Bộ test | Line | Function | Branch | File đạt ngưỡng (≥ 80% line) |',
    '| --- | --- | --- | --- | --- |',
    ...rows.map(({ name, row }) => row?.trim() || `| ${LABELS[name] ?? `\`${name}\``} | — | — | — | — |`),
    '',
  ].join('\n')
}

async function cargo(args: string[]): Promise<number> {
  console.log(`$ cargo ${args.join(' ')}`)
  return Bun.spawn(['cargo', ...args], { stdout: 'inherit', stderr: 'inherit' }).exited
}

async function mustCargo(args: string[]) {
  const code = await cargo(args)
  if (code !== 0) throw new Error(`cargo ${args.slice(0, 2).join(' ')} thoát với mã ${code}`)
}

const isProfile = (file: string) => file.endsWith('.profraw')

function moveProfiles(from: string, to: string) {
  mkdirSync(to, { recursive: true })
  for (const file of readdirSync(from).filter(isProfile)) renameSync(path.join(from, file), path.join(to, file))
}

/** `llvm-cov report` → Cobertura → báo cáo chi tiết + dòng tổng quan. `total` là số chính (badge, Summary). */
async function summarize(name: string, reportArgs: string[]) {
  const xml = `coverage/${name}.xml`
  await mustCargo(['llvm-cov', 'report', '--workspace', ...reportArgs, '--cobertura', '--output-path', xml])
  const main = name === 'total'
  const child = Bun.spawn(['bun', `${import.meta.dir}/coverage-summary.ts`], {
    stdout: 'inherit',
    stderr: 'inherit',
    env: {
      ...Bun.env,
      COVERAGE_XML: xml,
      REPORT_TITLE: main ? 'Desktop Coverage' : `${LABELS[name] ?? name} Coverage`,
      // src/<module>, crates/<tên>/src/<module>
      GROUP_DEPTH: '4',
      ROW_LABEL: LABELS[name] ?? `\`${name}\``,
      OUTPUT_ROW: `coverage/row-${name}.md`,
      OUTPUT_MD: `coverage/${name}.md`,
      // Báo cáo PR gộp mọi bộ và có giới hạn độ dài: chi tiết từng bộ chỉ giữ các tệp yếu nhất.
      ...(main ? {} : { MAX_FILE_ROWS: '10', GITHUB_STEP_SUMMARY: '', GITHUB_OUTPUT: '' }),
    },
  })
  if ((await child.exited) !== 0) throw new Error(`Không dựng được báo cáo coverage của ${name}`)
}

async function runSuites(metadata: Metadata, ignore: string[]) {
  const suites = suitesOf(metadata)
  if (!suites.length) throw new Error('Không tìm thấy [[test]] nào của crate gốc')
  const dir = path.join(metadata.target_directory, 'llvm-cov-target')
  const store = path.join(metadata.target_directory, 'coverage-profiles')
  rmSync(store, { recursive: true, force: true })
  const flags = ['llvm-cov', '--no-report', '--workspace', '--all-features', '--branch']

  // Dữ liệu thô còn sót trong cache của lượt trước không được cộng vào lượt này.
  await mustCargo(['llvm-cov', 'clean', '--workspace'])
  // Build mọi binary mà không chạy test nào (`--no-report` không đi cùng `--no-run`).
  await mustCargo([...flags, '--', '--list', '--format', 'terse'])
  moveProfiles(dir, path.join(store, 'list'))

  const failed: string[] = []
  for (const suite of suites) {
    if ((await cargo([...flags, '--test', suite])) !== 0) failed.push(suite)
    moveProfiles(dir, path.join(store, suite))
  }

  const report = ['--branch', ...ignore]
  for (const suite of suites) {
    moveProfiles(path.join(store, suite), dir)
    // Bộ dừng giữa chừng có thể không ghi dữ liệu: giữ báo cáo của các bộ còn lại.
    if (readdirSync(dir).some(isProfile)) await summarize(suite, report)
    moveProfiles(dir, path.join(store, suite))
  }
  for (const suite of suites) moveProfiles(path.join(store, suite), dir)
  await summarize('total', report)

  const rows = await Promise.all(
    [...suites, 'total'].map(async (name) => {
      const file = Bun.file(`coverage/row-${name}.md`)
      return { name, row: (await file.exists()) ? await file.text() : undefined }
    }),
  )
  await Bun.write('coverage/suites.md', table(rows))
  if (failed.length) throw new Error(`Bộ test lỗi khi đo coverage: ${failed.join(', ')}`)
}

if (import.meta.main) {
  rmSync('coverage', { recursive: true, force: true })
  mkdirSync('coverage')
  const ignoreFile = Bun.file('coverage-ignore.txt')
  const ignore = ignoreArgs((await ignoreFile.exists()) ? await ignoreFile.text() : '')
  if (process.argv[2] === 'e2e') {
    await summarize('e2e', ['--release'])
  } else {
    const metadata = await Bun.$`cargo metadata --no-deps --format-version 1`.json()
    await runSuites(metadata, ignore)
  }
}
