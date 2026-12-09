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
// Только вызов хука: `useUtils()` сюда не попадает, а `useMutation()` проверяется
// отдельно — у мутаций свой слой (глобальная `mutationCache`, см. ниже).
const USES_QUERY = /\.useQuery\s*\(/
const HANDLES_ERROR = /\bisError\b|<QueryError\b/
const USES_MUTATION = /\.useMutation\s*\(/
// Глобальная сеть отказов мутаций: без неё вызов без своего `onError` молчит.
const MUTATION_NET = /mutationCache:\s*new\s+MutationCache\s*\(/
const MUTATION_DECISION = /decideMutationError\s*\(/

function walk(dir: string, ext = /\.tsx$/): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full, ext))
    else if (ext.test(entry.name)) out.push(full)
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

/**
 * Тот же класс лжи, но на мутациях (волна F): до появления `mutationCache`
 * отказ `tasks.updateStatus` выглядел ровно как успешное действие — строка
 * оставалась в прежнем статусе, и экран не говорил ничего.
 *
 * Честная граница слоя (замер по исходникам `src`): вызовов `useMutation` — 49,
 * из них 46 имеют свой `onError` и показывают отказ сами. На глобальную сеть
 * остаются опираться 3 вызова (сделки и настройки). То есть сеть — не «единственный
 * слой», а подстраховка для тех, у кого нет локальной ветки, и механизм, который
 * обязан НЕ дублировать тост там, где ветка есть. Поэтому проверяется не
 * добросовестность каждого вызова (её меряет `mutation-error`), а целостность
 * самого слоя: единственный `QueryClient` собран с `mutationCache`, и решение об
 * отказе вынесено в чистую функцию.
 */
describe("гейт: отказы мутаций покрыты глобальной сетью", () => {
  const provider = path.join(SRC, "lib", "trpc", "provider.tsx")
  const mutationFiles = files.filter((file) => USES_MUTATION.test(fs.readFileSync(file, "utf8")))
  const NEW_CLIENT = /new QueryClient\(/
  // `.ts` тоже: клиент равным образом заводится в модуле без JSX, и проверка,
  // видящая только `.tsx`, на таком пропуске молчала бы (замерено мутацией).
  const codeFiles = walk(SRC, /\.tsx?$/)

  it("обход действительно видит вызовы мутаций", () => {
    expect(mutationFiles.length).toBeGreaterThanOrEqual(10)
    expect(mutationFiles.map(rel)).toContain("app/(dashboard)/tasks/page.tsx")
  })

  it("провайдер строит клиент с mutationCache и общим решением об ошибке", () => {
    const source = fs.readFileSync(provider, "utf8")
    expect(source).toMatch(MUTATION_NET)
    expect(source).toMatch(MUTATION_DECISION)
  })

  it("клиент собирается в одном месте: второй QueryClient без сети не обходит гейт", () => {
    const builders = codeFiles.filter((file) => NEW_CLIENT.test(fs.readFileSync(file, "utf8")))
    expect(builders.map(rel), "кто-то собрал QueryClient мимо провайдера").toEqual([
      "lib/trpc/provider.tsx",
    ])
  })

  it("детектор сети ловит её отсутствие (самопроверка)", () => {
    expect(MUTATION_NET.test("new QueryClient({ queryCache: new QueryCache({}) })")).toBe(false)
    expect(MUTATION_NET.test("mutationCache: new MutationCache({ onError })")).toBe(true)
    expect(MUTATION_DECISION.test("const decision = decideMutationError(error, true)")).toBe(true)
    expect(MUTATION_DECISION.test("toast.error(error.message)")).toBe(false)
    expect(NEW_CLIENT.test("export function createTrpcQueryClient(navigate) {")).toBe(false)
    expect(NEW_CLIENT.test("const client = new QueryClient({})")).toBe(true)
  })
})
