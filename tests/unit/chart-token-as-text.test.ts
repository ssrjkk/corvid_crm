import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"

/**
 * Гейт #164: токен графика не имеет права быть цветом текста.
 *
 * `--chart-1..5` — палитра серий recharts, она обязана оставаться неизменной в
 * обеих темах (закон «amber для ожидания», см. .agents/skills/corvid-design).
 * Как ТЕКСТ эти значения нечитаемы: живой замер на /calendar дал янтарную
 * подпись проекта 2.11:1 на бумажной ячейке при норме 4.5 (11px), и axe-core
 * поймал то же самое как color-contrast×2 impact=serious. раньше это выглядело
 * зелёным: парсер цвета в пробе читал только rgba(), а getComputedStyle проекта
 * отдаёт lab()/oklch(), поэтому узел просто выпадал из проверки — тот же класс
 * ложной зелени, из-за которого заведена эта проверка.
 *
 * Разрешено: fill/stroke/bg-_chart-N (подложка, линия, точка). Запрещено:
 * text-chart-N — для текста существует янтарная пара amber-700/amber-300.
 */

const SRC = path.join(process.cwd(), "src")
// Без флага /g: у глобального regex .test() помнит lastIndex и второй вызов на
// той же строке дал бы ложный пропуск.
const CHART_AS_TEXT = /((^|[\s"'`{])text-chart-\d)|color[:=]\s*["'`]var\(--chart-\d/
// Легальное употребление: подложка, линия, точка, маркер оси.
const CHART_AS_PAINT = /(?:^|[^\w-])(?:bg|fill|stroke|ring|from|to)-chart-\d|var\(--chart-\d\)/

function tsxFiles(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.tsx?$/.test(entry.name)) out.push(full)
    }
  }
  walk(SRC)
  return out
}

const files = tsxFiles()
const rel = (file: string) => path.relative(SRC, file).replace(/\\/g, "/")

/** Строки кода без комментариев — класс в комментарии дефектом не считается. */
function codeLines(file: string): string[] {
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .map((line, i) => ({ line, n: i + 1 }))
    .filter(({ line }) => !/^\s*(\/\/|\*|\/\*)/.test(line))
}

const hits = files.flatMap((file) =>
  codeLines(file)
    .filter(({ line }) => CHART_AS_TEXT.test(line))
    .map(({ line, n }) => `${rel(file)}:${n} → ${line.trim().slice(0, 90)}`),
)

describe("Графический токен не используется как цвет текста (#164)", () => {
  it("сканер видит исходники и легальное употребление chart- в подложках", () => {
    // Позитивный контроль: без него пустой список выше неотличим от сломанной
    // регулярки — ровно та ложная зелень, которую ловит эта находка.
    expect(files.length).toBeGreaterThan(40)
    const chartFill = files.filter((file) =>
      codeLines(file).some(({ line }) => CHART_AS_PAINT.test(line)),
    )
    expect(chartFill.map(rel).sort()).toEqual(
      expect.arrayContaining([
        "app/(dashboard)/calendar/page.tsx",
        "app/(dashboard)/dashboard/page.tsx",
      ]),
    )
  })

  it("в коде нет ни одного text-chart-*", () => {
    expect(hits).toEqual([])
  })

  it("подпись проекта в календаре читается: янтарь вместо chart-4", () => {
    const page = fs.readFileSync(path.join(SRC, "app/(dashboard)/calendar/page.tsx"), "utf8")
    expect(page).toContain('"text-amber-700 dark:text-amber-300"')
    expect(page).toContain('event.kind === "task" ? "text-primary" : "text-amber-700 dark:text-amber-300"')
    // Тот же тон уже канонизирован для приоритета HIGH — календарь не вводит новый.
    const labels = fs.readFileSync(path.join(SRC, "lib/labels.ts"), "utf8")
    expect(labels).toContain('if (priority === "HIGH") return "text-amber-700 dark:text-amber-300"')
  })
})
