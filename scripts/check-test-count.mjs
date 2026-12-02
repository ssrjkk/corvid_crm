#!/usr/bin/env node
/**
 * Сверяет число vitest-тестов и файлов в README.ru.md с итогом свежего прогона.
 * Замыкает цепочку гейтов: tests/unit/docs-counters.test.ts выравнивает все
 * витринные поверхности относительно README, а сам README сверяется с настоящим
 * прогоном здесь — по строке итога лога, а не по догадке.
 *
 * usage: node scripts/check-test-count.mjs [path/to/vitest.log]
 * exit 0 = совпадает, 1 = расходится, 2 = не разобрал вход (анти-вакуум).
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const ANSI = new RegExp(String.fromCharCode(27) + "\\[[0-9;]*m", "g")
const logPath = resolve(process.argv[2] ?? "vitest.log")
let raw = ""
try {
  raw = readFileSync(logPath, "utf8")
} catch {
  console.error(`check-test-count: лог не читается: ${logPath}`)
  process.exit(2)
}
const log = raw.replace(new RegExp(ANSI.source, "g"), "")

/** Последняя строка итога: «Tests  4 failed | 372 passed (376)» → 376. */
function total(label) {
  const lines = log.split(/\r?\n/).filter((l) => l.includes(label))
  if (lines.length === 0) return null
  const m = lines[lines.length - 1].match(/\((\d+)\)\s*$/)
  return m ? Number(m[1]) : null
}

const actual = total("Tests")
const actualFiles = total("Test Files")
// Срез «тест*», не «тестов»: числительное меняется с последней цифрой
// («388 тестов», но «391 тест») — фиксированная форма распадалась бы молча.
const claim = readFileSync(resolve("README.ru.md"), "utf8").match(
  /\*\*Vitest:\*\*\s*(\d+)\s*файл[а-яё]*\s*\/\s*(\d+)\s*тест[а-яё]*/i,
)

if (actual === null || actualFiles === null || !claim) {
  console.error(
    `check-test-count: не разобрал вход (log=${logPath}, Tests=${actual}, ` +
      `Test Files=${actualFiles}, README=${claim ? "ок" : "нет строки"}). ` +
      `Гейт не может молчать: это красный, а не зелёный.`,
  )
  process.exit(2)
}

const [filesClaim, testsClaim] = [Number(claim[1]), Number(claim[2])]
const bad = []
if (testsClaim !== actual) bad.push(`тестов: README ${testsClaim}, прогон ${actual}`)
if (filesClaim !== actualFiles) bad.push(`файлов: README ${filesClaim}, прогон ${actualFiles}`)

if (bad.length) {
  console.error(`check-test-count: README.ru.md расходится с прогоном — ${bad.join("; ")}`)
  process.exit(1)
}
console.log(`check-test-count: README = прогон (${actualFiles} файлов / ${actual} тестов)`)
