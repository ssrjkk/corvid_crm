import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { navGroups, navItems, sectionLabelFor } from "@/lib/nav"

/**
 * Гейт #184 (волна 3): карта разделов обязана покрывать маршруты группы.
 *
 * `(dashboard)/error.tsx` называет раздел по `sectionLabelFor(pathname)`. Если
 * сегмента нет в `navGroups`, граница для него молча показывает обезличенное
 * «Не удалось открыть страницу» — ровно тот дефект, который волна и закрывала,
 * только проверять его надо не глазами: сайдбар и граница теперь читают один
 * список, а этот гейт следит, что список не отстал от файловой структуры.
 *
 * Проверка двусторонняя: маршрут без подписи = безымянная ошибка; подпись без
 * маршрута = пункт меню в 404.
 */

const DASH = path.join(process.cwd(), "src", "app", "(dashboard)")

/** Сегменты группы, у которых есть собственная страница, в виде путей приложения. */
function routeFolders(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const full = path.join(dir, entry.name)
    if (fs.existsSync(path.join(full, "page.tsx"))) out.push("/" + entry.name)
    out.push(...routeFolders(full).map((child) => "/" + entry.name + child))
  }
  return out
}

const routes = routeFolders(DASH)

describe("Карта разделов покрывает маршруты (#184)", () => {
  it("сканер видит маршруты группы и весь список навигации", () => {
    // Пустой список нарушений при пустом списке маршрутов означал бы сломавшийся
    // сканер, а не чистый код — тот же класс, что в field-naming-source.test.ts.
    expect(routes.length).toBeGreaterThanOrEqual(13)
    expect(navItems.length).toBeGreaterThanOrEqual(13)
    expect(navGroups.length).toBeGreaterThanOrEqual(4)
  })

  it("каждый маршрут группы относится к названному разделу", () => {
    const unnamed = routes
      .filter((route) => sectionLabelFor(route) === null)
      .map((route) => `${route} → ${sectionLabelFor(route) ?? "null"}`)
    expect(unnamed).toEqual([])
  })

  it("каждый пункт навигации ведёт на существующую страницу", () => {
    const known = new Set(routes)
    const dead = navItems.filter((item) => !known.has(item.href)).map((item) => item.href)
    expect(dead).toEqual([])
  })

  it("подписи не дублируются: самый длинный префикс однозначен", () => {
    // `sectionLabelFor` выбирает самый длинный совпавший префикс. Два пункта с
    // одним href сделали бы выбор зависимым от порядка в массиве, а две одинаковые
    // подписи в разных группах либили бы экран «раздел» смысла.
    const hrefs = navItems.map((item) => item.href)
    expect(hrefs.filter((href, i) => hrefs.indexOf(href) !== i)).toEqual([])
    const labels = navItems.map((item) => item.label)
    expect(labels.filter((label, i) => labels.indexOf(label) !== i)).toEqual([])
  })

  it("вне навигации подписи нет — граница честно говорит общий текст", () => {
    expect(sectionLabelFor(null)).toBeNull()
    expect(sectionLabelFor("/sign-in")).toBeNull()
    expect(sectionLabelFor("/deals")).toBe("Сделки")
    expect(sectionLabelFor("/deals/abc-123")).toBe("Сделки")
    expect(sectionLabelFor("/tasks/board")).toBe("Доска задач")
  })
})
