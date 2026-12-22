/**
 * Đọc log `cargo test --no-fail-fast` của repo desktop → bảng kết quả theo suite (`desktop-results.md`).
 * Suite là `tests/suite_<tên>.rs`; tên lấy từ log nên thêm suite mới không phải sửa ở đây.
 */
export type Suite = { name: string; passed: number; failed: string[]; skipped: number; finished: boolean }

const MAX_FAILURES = 20

export function parseCargoTest(log: string): Suite[] {
  const suites: Suite[] = []
  let current: Suite | undefined
  // `cargo` tô màu cả khi ghi ra tệp (CARGO_TERM_COLOR=always).
  for (const line of log.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/)) {
    const running = /^\s*(Running|Doc-tests) (\S+)/.exec(line)
    if (running) {
      const name = running[1] === 'Running' ? /suite_(\w+)\.rs$/.exec(running[2])?.[1] : undefined
      current = name ? { name, passed: 0, failed: [], skipped: 0, finished: false } : undefined
      if (current) suites.push(current)
      continue
    }
    if (!current) continue
    const failed = /^test (.+) \.\.\. FAILED$/.exec(line)?.[1]
    if (failed) current.failed.push(failed)
    const result = /^test result: \S+ (\d+) passed; (\d+) failed; (\d+) ignored/.exec(line)
    if (result) {
      current.passed = Number(result[1])
      current.skipped = Number(result[3])
      current.finished = true
      // Test in ra màn hình có thể làm vỡ dòng `... FAILED`: danh sách tên phải khớp số lượng.
      while (current.failed.length < Number(result[2])) current.failed.push('(không đọc được tên test)')
    }
  }
  return suites
}

/** Chỉ dựng báo cáo: đỏ/xanh do mã thoát của `cargo test` quyết định. */
export function report(suites: Suite[]): string {
  const rows = ['### Test theo suite', '', '| Suite | Kết quả | Đạt | Lỗi | Bỏ qua |', '| --- | --- | ---: | ---: | ---: |']
  const failures: string[] = []
  for (const { name, passed, failed, skipped, finished } of suites) {
    const status = !finished ? '💥 Dừng giữa chừng' : failed.length ? '❌ Failed' : '✅ Passed'
    rows.push(`| \`${name}\` | ${status} | ${passed} | ${failed.length} | ${skipped} |`)
    failures.push(...failed.map((test) => `${name}: ${test}`))
    if (!finished) failures.push(`${name}: tiến trình test dừng trước khi báo kết quả`)
  }
  if (!suites.length) {
    rows.push('| — | ❌ Không suite nào chạy (thường do lỗi biên dịch, xem log) | 0 | 0 | 0 |')
  }
  if (failures.length) {
    rows.push('', `<details><summary>Test lỗi (${failures.length}, hiện tối đa ${MAX_FAILURES})</summary>`, '', '<pre>',
      ...failures.slice(0, MAX_FAILURES).map((failure) => Bun.escapeHTML(failure.slice(0, 240))), '</pre></details>')
  }
  return `${rows.join('\n')}\n\n`
}

if (import.meta.main) {
  const log = Bun.file(Bun.env.CARGO_TEST_LOG ?? 'cargo-test.log')
  const body = report(parseCargoTest((await log.exists()) ? await log.text() : ''))
  await Bun.write('desktop-results.md', body)
  if (Bun.env.GITHUB_STEP_SUMMARY) await Bun.write(Bun.env.GITHUB_STEP_SUMMARY, body)
}
