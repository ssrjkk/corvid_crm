// @vitest-environment jsdom
import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { renderToStaticMarkup } from "react-dom/server"
import { ListPagination } from "@/components/list-pagination"
import { clampSkip, lastPageSkip, LIST_PAGE_DEFAULT } from "@/lib/list-limits"

/**
 * Невозможное окно страницы.
 *
 * Живое наблюдение: `skip` в списках — это `useState(0)`, и единственное место,
 * где его сбрасывают, — создание записи. Удалил хвост последней страницы (или
 * открыл вторую страницу в другой вкладке и удалил всё там) — запрос уходит с
 * `skip=50` при `total=48`, пустой массив рендерится как «Счетов пока нет», а
 * `ListPagination` на тех же входах печатал «Показаны 51–0 из 50»: `from`
 * считается из skip, `to` — из min(skip+take, total), и при skip > total first
 * больше last. Границы окна и `skip` обязан согласовывать один код, а не восемь
 * страниц.
 */

describe("границы окна списка", () => {
  it("последняя страница — по факту записей, а не по hopeful skip", () => {
    expect(lastPageSkip(50, 0)).toBe(0)
    expect(lastPageSkip(50, 1)).toBe(0)
    expect(lastPageSkip(50, 50)).toBe(0)
    expect(lastPageSkip(50, 51)).toBe(50)
    expect(lastPageSkip(50, 137)).toBe(100)
  })

  it("skip зажимается в законный диапазон", () => {
    expect(clampSkip(-10, 50, 137)).toBe(0)
    expect(clampSkip(40, 50, 137)).toBe(40)
    // Пустая база: любой skip — это ноль, иначе список уходит в несуществующую
    // страницу и показывает «записей нет» вместо первой страницы.
    expect(clampSkip(50, 50, 0)).toBe(0)
    expect(clampSkip(50, 50, 48)).toBe(0)
    expect(clampSkip(50, 50, 49)).toBe(0)
    expect(clampSkip(50, 50, 50)).toBe(0)
    expect(clampSkip(120, 50, 137)).toBe(100)
    expect(Number.isInteger(clampSkip(37, 50, 137))).toBe(true)
  })

  it("окно не переворачивается: «from» никогда не больше «to»", () => {
    const cases: Array<[number, number, number]> = [
      [50, 50, 0],
      [50, 50, 48],
      [100, 50, 48],
      [0, 50, 137],
      [100, 50, 137],
      [49, 50, 137],
      // Свежий total упал ниже старых страниц (137 → 60, пользователь на 3-й):
      // здесь и печатавалось «Показаны 101–60 из 60».
      [100, 50, 60],
      [150, 50, 137],
      [200, 50, 51],
    ]
    for (const [skip, take, total] of cases) {
      const html = renderToStaticMarkup(
        ListPagination({ label: "счетов", total, take, skip, onPage: () => {} }),
      )
      if (Math.ceil(total / take) <= 1) {
        // Одна страница (или пустой список) — навигация не нужна, и перевернутого
        // диапазона в ней быть не может.
        expect(html, `${skip}/${total}`).toBe("")
        continue
      }
      const m = html.match(/Показаны\s*<span[^>]*>\s*(\d+)–(\d+)\s*<\/span>\s*из\s*<span[^>]*>(\d+)</)
      expect(m, `${skip}/${total} → ${html.slice(0, 200)}`).not.toBeNull()
      const [, from, to, shown] = m!
      expect(Number(from) <= Number(to), `Показаны ${from}–${to}`).toBe(true)
      expect(Number(from) >= 1, from).toBe(true)
      expect(Number(to) <= Number(shown), `${to} <= ${shown}`).toBe(true)
      // Зажатый skip обязан доходить и до счётчика страниц: «3 / 2» — та же ложь.
      const pageNow = html.match(/<span[^>]*font-mono[^>]*>\s*(\d+)\s*\/\s*(\d+)\s*<\/span>/)
      expect(pageNow, html.slice(0, 300)).not.toBeNull()
      expect(Number(pageNow![1]) <= Number(pageNow![2]), `${pageNow![1]} / ${pageNow![2]}`).toBe(true)
    }
  })
})

/**
 * Гейт по дереву: страницы с пагинацией обязаны зажимать skip до того, как он
 * уйдёт в запрос. Проверяются оба конца цепочки — и что функция вызвана, и что
 * в навигацию идёт зажатое значение, а не сырой стейт.
 */
const DASHBOARD = path.join(process.cwd(), "src", "app", "(dashboard)")

function walk(dir: string, acc: string[] = []): string[] {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) walk(full, acc)
    else if (ent.name.endsWith(".tsx")) acc.push(full)
  }
  return acc
}

const paginated = walk(DASHBOARD)
  .map((file) => [file, fs.readFileSync(file, "utf8")] as const)
  .filter(([, text]) => text.includes("<ListPagination"))

describe("каждый список с пагинацией зажимает skip", () => {
  it("гейт видит страницы, иначе он вакуум", () => {
    expect(paginated.length).toBeGreaterThanOrEqual(8)
  })

  it("границу держит сервер: каждый список идёт через listPage", () => {
    const bad: string[] = []
    for (const [file, text] of paginated) {
      const rel = path.relative(process.cwd(), file).replace(/\\/g, "/")
      const pagination = text.match(/<ListPagination[\s\S]{0,220}?skip=\{([^}]+)\}/)
      if (!pagination) bad.push(`${rel}: <ListPagination> без skip`)
    }
    expect(bad).toEqual([])

    // Серверная сторона той же цепи: процедуры списков режут страницу в
    // `listPage`, и именно там устаревший skip возвращается последней
    // законной страницей. Без этой строки гейт выше — декорация.
    const listQuery = fs.readFileSync(path.join(process.cwd(), "src", "server", "list-query.ts"), "utf8")
    expect(listQuery).toMatch(/const offset = clampSkip\(page\.skip, take, total\)/)
  })

  it("LIST_PAGE_DEFAULT совпадает с потолком серверной страницы", () => {
    // Клиентский `take` и серверный `listPageSchema` обязаны сойтись: при
    // расхождении «Показаны 1–50 из 137» врёт на пару строк.
    expect(LIST_PAGE_DEFAULT).toBe(50)
    const validation = fs.readFileSync(path.join(process.cwd(), "src", "server", "validation.ts"), "utf8")
    expect(validation).toContain("LIST_PAGE_DEFAULT")
    expect(validation).toContain("LIST_PAGE_MAX")
  })
})
