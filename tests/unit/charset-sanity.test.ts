import { describe, expect, it } from "vitest"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join, relative } from "node:path"

/**
 * Гейт «в наших файлах нет посторонних письменностей» (W4).
 *
 * Класс дефекта пойман вживую четыре раза за один проект: в текст коммита, в
 * комментарий `src/lib/csv.ts`, в шапку `src/server/list-query.ts` и в подпись
 * `tests/unit/lead-ingestion-xss-source.test.ts` попадали сначала иероглиф
 * U+5F31, потом U+603B/U+6570, потом U+0301 (ударение поверх «е» в слове
 * «срез») и U+017C (кхмерский гласный знак внутри слова «впечатлению») — всё
 * это мои собственные правки, а не чужой код. Ни один случай не ломал
 * поведение: ломался текст, который человек читает как русский, и поиск по
 * нему.
 *
 * Проверяются только написанные человеком файлы: `src/generated` — вывод
 * Prisma, `.agents/skills/**` — вендорные документационные паки. В них свои
 * глифы, и они нам не принадлежат.
 */
const ROOT = process.cwd()

const DIRS = ["src/app", "src/components", "src/lib", "src/server", "tests", "scripts", "docs"]
const FILES = ["README.md", "README.ru.md", "PROMPT.md", "AGENTS.md"]
const SKIP_DIRS = ["node_modules", ".next", ".git", "artifacts"]
const EXTENSIONS = /\.(ts|tsx|mjs|cjs|js|json|md|yml|yaml|sql|html)$/

/**
 * Подозрительное: соединительные диакритики (U+0300…U+036F), письмо от Огам до
 * Кхмерского (U+1680…U+17FF), CJK/Канджи/Хангыль (U+2E80…U+9FFF), селекторы
 * варианта (U+FE00…U+FE0F) и BOM (U+FEFF) внутри файла. Русская типографика
 * («ё», «», ·, ±, §, ≥, −, ₽) намеренно не входит: она живёт в подписях статусов
 * и в замерах поясов.
 */
const ESC = (hex: string) => "\\" + "u" + hex
const SUSPECT = new RegExp(
  "[" +
    ESC("0300") +
    "-" +
    ESC("036f") +
    ESC("1680") +
    "-" +
    ESC("17ff") +
    ESC("2e80") +
    "-" +
    ESC("9fff") +
    ESC("fe00") +
    "-" +
    ESC("fe0f") +
    ESC("feff") +
    "]",
)

const CODEPOINT = (ch: string) => "U+" + (ch.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")

function exists(path: string) {
  try {
    statSync(path)
    return true
  } catch {
    return false
  }
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.includes(entry)) continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (EXTENSIONS.test(entry)) out.push(full)
  }
  return out
}

function collectFiles(): string[] {
  const out: string[] = []
  for (const dir of DIRS) {
    const full = join(ROOT, dir)
    if (exists(full)) walk(full, out)
  }
  for (const file of FILES) if (exists(join(ROOT, file))) out.push(join(ROOT, file))
  return out
}

function findSuspects(files: string[]) {
  const hits: string[] = []
  for (const file of files) {
    const lines = readFileSync(file, "utf8").split("\n")
    lines.forEach((line, index) => {
      const match = SUSPECT.exec(line)
      if (!match) return
      hits.push(`${relative(ROOT, file)}:${index + 1} ${CODEPOINT(match[0])} ${line.trim().slice(0, 70)}`)
    })
  }
  return hits
}

describe("гейт: в написанных человеком файлах нет посторонних письменностей", () => {
  // Позитивный контроль: пустый список от сломанного сканера обязан
  // отличаться от пустого списка чистого дерева.
  it("сканер ловит подсаженный иероглиф, ударение и BOM", () => {
    const CJK = String.fromCodePoint(0x5f31)
    const ACUTE = String.fromCodePoint(0x301)
    const BOM = String.fromCodePoint(0xfeff)
    expect(SUSPECT.test(`// комментарий ${CJK}`)).toBe(true)
    expect(SUSPECT.test(`срез${ACUTE} метки`)).toBe(true)
    expect(SUSPECT.test(BOM + 'import "x"')).toBe(true)
    expect(SUSPECT.test("«Выиграна» · ±3 ₽ ≥ 4.5:1")).toBe(false)
    // Тот же сканер, прогнанный по файлу-ловушке, обязан назвать строку.
    expect(findSuspects([join(ROOT, "tests", "unit", "charset-sanity.fixture.txt")])).toHaveLength(1)
  })

  it("исходники, тесты, скрипты и документы чисты", () => {
    const files = collectFiles()
    // Список не пустой и содержит именно те файлы, где дефекты и случались:
    // иначе «пустой список нарушений» неотличим от сломавшегося обхода.
    expect(files).toContain(join(ROOT, "src", "lib", "csv.ts"))
    expect(files).toContain(join(ROOT, "src", "server", "list-query.ts"))
    expect(files).toContain(join(ROOT, "tests", "unit", "lead-ingestion-xss-source.test.ts"))
    expect(files.length).toBeGreaterThan(150)
    expect(findSuspects(files)).toEqual([])
  })
})
