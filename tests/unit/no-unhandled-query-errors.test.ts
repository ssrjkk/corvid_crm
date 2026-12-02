import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"

/**
 * W1 «Без сюрпризов, часть 2»: у упавшего запроса должен быть свой экран.
 *
 * До этой правки `isError` в corvid не встречался ни разу (25 вызовов `useQuery`),
 * и сбой `/api/trpc` рисовал ровно то же, что пустая база: «Сделок пока нет —
 * создайте первую», пустой дашборд с нулями, «Нет данных» на графике. Пользователь
 * в такой момент читает «у меня нет сделок», а на самом деле «CRM не ответила» —
 * это не косметика, а ложь интерфейса о данных.
 *
 * Проверка по исходникам, а не по поведению: в SSR «ошибки нет» ничего не
 * доказывает (запрос не выполнялся), а вызов `useQuery()` без ветки ошибки
 * доказывает. Поведение конкретного экрана закреплено отдельно —
 * `tests/app/query-error-states.test.tsx`.
 */

const SRC = path.join(process.cwd(), "src")
// Только вызов хука: `useUtils()`/`useMutation()` сюда не попадают, и это
// намеренно — мутации уже показывают ошибку тостом через trpcToastMessage.
const USES_QUERY = /\.useQuery\s*\(/
const HANDLES_ERROR = /\bisError\b|<QueryError\b/

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (/\.tsx$/.test(entry.name)) out.push(full)
  }
  return out
}

const files = walk(SRC)
const rel = (file: string) => path.relative(SRC, file).replace(/\\/g, "/")
const queryFiles = files.filter((file) => USES_QUERY.test(fs.readFileSync(file, "utf8")))

describe("гейт: каждый экран с запросом различает пустоту и ошибку", () => {
  it("обход действительно что-то видит", () => {
    // «Ноль нарушений» в пустом списке — выключенная проверка, а не успех.
    expect(files.length).toBeGreaterThan(30)
    expect(queryFiles.length).toBeGreaterThanOrEqual(15)
    expect(queryFiles.map(rel)).toContain("app/(dashboard)/deals/page.tsx")
    expect(queryFiles.map(rel)).toContain("app/(dashboard)/dashboard/page.tsx")
  })

  it("детектор ловит нарушение и не даёт ложных срабатываний (самопроверка)", () => {
    expect(USES_QUERY.test("const { data } = trpc.deals.getAll.useQuery()")).toBe(true)
    expect(USES_QUERY.test("const utils = trpc.useUtils()")).toBe(false)
    expect(HANDLES_ERROR.test("const { data, isError } = q; if (isError) …")).toBe(true)
    expect(HANDLES_ERROR.test("<QueryError subject=\"сделок\" />")).toBe(true)
    expect(HANDLES_ERROR.test("const { data } = trpc.deals.getAll.useQuery()")).toBe(false)
  })

  it("ни один экран не игнорирует ошибку запроса", () => {
    const offenders: string[] = []
    for (const file of queryFiles) {
      const source = fs.readFileSync(file, "utf8")
      if (!HANDLES_ERROR.test(source)) offenders.push(rel(file))
    }
    expect(offenders).toEqual([])
  })
})
