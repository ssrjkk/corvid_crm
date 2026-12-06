import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import {
  dealStatusLabels,
  invoiceStatusLabels,
  leadStatusLabels,
  projectStatusLabels,
  taskStatusLabels,
} from "@/lib/labels"

/**
 * Гейт единственного источника меток статуса (волна UI/state).
 *
 * Что именно ломается без него: одна и та же сущность называлась по-разному на
 * двух экранах. Доска звала отменённую задачу «Отменено», бейдж той же задачи —
 * «Отменена» (taskStatusLabels), а фильтр проектов писал «На проверке» там, где
 * карточка и CSV-колонка — «Проверка». Плюс каждая страница держала вторую
 * копию подписей: `items={…}` и `<SelectItem>` переписывались вручную, и
 * правка одной строки в labels.ts не меняла фильтр.
 *
 * Источник правды — `src/lib/labels.ts`; всё остальное обязано его читать.
 * Гейт статический: проверяется форма исходника (локальной карты меток нет),
 * а не поведение — живое расхождение видно только в браузере.
 *
 * Позитивные контролы обязательны: без них пустой список нарушений неотличим
 * от сломавшегося сканера.
 */

const ROOT = process.cwd()
const SRC = path.join(ROOT, "src")

function walk(dir: string, re: RegExp): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full, re))
    else if (re.test(entry.name)) out.push(full)
  }
  return out
}

const sources = walk(SRC, /\.tsx?$/).map((file) => ({
  rel: path.relative(SRC, file).replace(/\\/g, "/"),
  text: fs.readFileSync(file, "utf8"),
}))

// `SCREAMING_CASE: "Кириллица"` — так выглядит локальная копия карты меток.
// Ключ обязан быть статусом перечисления, чтобы не поймать `RU: "Русский"` в
// справочнике языков и не словить `label: "…"` (ключ не в верхнем регистре).
const STATUS_KEYS = new Set([
  ...Object.keys(dealStatusLabels),
  ...Object.keys(taskStatusLabels),
  ...Object.keys(projectStatusLabels),
  ...Object.keys(leadStatusLabels),
  ...Object.keys(invoiceStatusLabels),
])

function inlineLabelMaps(text: string): string[] {
  return [...text.matchAll(/^([\t ]+)([A-Z][A-Z_]{2,}):\s*"([А-ЯЁа-яё][^"]*)"/gm)]
    .filter((m) => STATUS_KEYS.has(m[2]))
    .map((m) => `${m[2]}: "${m[3]}"`)
}

describe("метки статуса живут в одном месте", () => {
  it("вне labels.ts нет ни одной локальной карты меток статуса", () => {
    const bad = sources
      .filter((s) => s.rel !== "lib/labels.ts")
      .flatMap((s) => inlineLabelMaps(s.text).map((hit) => `${s.rel}: ${hit}`))
    expect(bad, "страница переписала метку вместо импорта из labels.ts").toEqual([])
  })

  it("сканер видит подсаженную локальную карту (самопроверка)", () => {
    const planted = `
                items={{
                  ALL: "Все статусы",
                  TODO: "К выполнению",
                  CANCELLED: "Отменено",
                }}`
    const hits = inlineLabelMaps(planted)
    expect(hits, "подсадка не прошла в детектор").toContain('CANCELLED: "Отменено"')
    expect(hits).toContain('TODO: "К выполнению"')
    // НЕ статусный ключ не должен ловиться, иначе гейт краснеет на безобидных
    // словарях (`RU: "Русский"`) и его начнут отключать.
    expect(inlineLabelMaps('  RU: "Русский",\n  DE: "Немецкий",')).toEqual([])
  })

  it("фильтры списков и колонки доски читают labels.ts", () => {
    const read = (rel: string) =>
      fs.readFileSync(path.join(SRC, "app", "(dashboard)", rel), "utf8")

    const deals = read("deals/page.tsx")
    const tasks = read("tasks/page.tsx")
    const projects = read("projects/page.tsx")
    const board = read("tasks/board/page.tsx")

    expect(deals).toContain("statusFilterItems(dealStatusLabels)")
    expect(tasks).toContain("statusFilterItems(taskStatusLabels)")
    expect(projects).toContain("statusFilterItems(projectStatusLabels)")
    expect(board).toContain("taskStatusLabels[id]")

    // Одна копия подписей на файл: `items` и `<SelectItem>` обязан питааться из
    // одного объекта, иначе правка карты разъедётся внутри одного селекта.
    for (const [name, text, options] of [
      ["deals/page.tsx", deals, "dealStatusOptions"],
      ["tasks/page.tsx", tasks, "taskStatusOptions"],
      ["projects/page.tsx", projects, "projectStatusOptions"],
    ] as const) {
      expect(text, `${name}: селект не принимает items из карты меток`).toContain(
        `items={${options}}`,
      )
      expect(text, `${name}: <SelectItem> переписаны вручную`).toContain(
        `Object.entries(${options}).map(`,
      )
    }
  })

  it("пробел статуса: у задачи отменённая форма одна", () => {
    // Тот самый дефект: колонка «Отменено» против бейджа «Отменена».
    expect(taskStatusLabels.CANCELLED).toBe("Отменена")
    expect(projectStatusLabels.REVIEW).toBe(taskStatusLabels.REVIEW)
    const board = fs.readFileSync(
      path.join(SRC, "app", "(dashboard)", "tasks", "board", "page.tsx"),
      "utf8",
    )
    expect(board, "доска продолжает печатать собственный заголовок колонки").not.toMatch(/title: "/)
  })
})

describe("типографика: многоточие одно", () => {
  // Три точки вместо «…» — тот же класс, что два имени для одного статуса: на
  // одной странице «Вход…», на другой «Вход...».
  const ELLIPSIS = /[А-Яа-яЁё]\.\.\./

  it("в src нет кириллицы с тремя точками", () => {
    const bad = sources
      .filter((s) => ELLIPSIS.test(s.text))
      .map((s) => `${s.rel}: ${(s.text.match(new RegExp(ELLIPSIS.source, "g")) ?? []).join(" ")}`)
    expect(bad, "многоточие набрано тремя точками").toEqual([])
  })

  it("детектор видит подсаженные точки (самопроверка)", () => {
    expect(/[А-Яа-яЁё]\.\.\./.test("Загрузка сделок...")).toBe(true)
    expect(/[А-Яа-яЁё]\.\.\./.test("spread ... rest")).toBe(false)
  })
})
