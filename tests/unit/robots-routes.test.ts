import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { PUBLIC_ROUTES } from "@/lib/route-guard"

/**
 * Гейт волны публичных границ: `robots.txt` обязан закрывать всю приватную
 * зону, а не её половину.
 *
 * Что ломалось: список `disallow` в `src/app/robots.ts` ведётся руками, и
 * `/leads` в него не попал — страница заявок (чужие персональные данные из
 * verso) осталась открытой для индексации, хотя граница маршрутов её давно
 * защищает. Класс тот же, что и позабытый маршрут в списке защищённых, но
 * последствия другие: редирект гостя — это доступ, а `Disallow` — это
 * обещание не показывать адрес снаружи. Заметить глазами нельзя: файл
 * выглядит целым, а раскрывает его только новый сегмент в `(dashboard)`.
 *
 * Поэтому сверка двусторонняя и структурная: каждый приватный маршрут обязан
 * быть в списке, каждый пункт списка обязан вести на существующий маршрут
 * (устаревший префикс — это тоже вранье в публичном файле), а лендинг обязан
 * оставаться открытым.
 */

const APP = path.join(process.cwd(), "src", "app")
const ROBOTS = fs.readFileSync(path.join(APP, "robots.ts"), "utf8")

/** Префиксы из `const disallow = [...]`: срез только массива, чтобы `allow: "/"` не попал в выборку. */
function disallowList(): string[] {
  const start = ROBOTS.indexOf("const disallow")
  expect(start, "в src/app/robots.ts нет массива `const disallow`").toBeGreaterThan(-1)
  const block = ROBOTS.slice(start + 1, ROBOTS.indexOf("]", start))
  return [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1])
}

/** Верхние сегменты страниц: `(dashboard)/deals/[id]` → `/deals`. */
function pageRoutes(): string[] {
  const out = new Set<string>()
  for (const group of ["(dashboard)", "(auth)"]) {
    const dir = path.join(APP, group)
    if (!fs.existsSync(dir)) continue
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      out.add("/" + entry.name.replace(/\[.*$/, "").replace(/\/$/, ""))
    }
  }
  if (fs.existsSync(path.join(APP, "api"))) out.add("/api")
  return [...out].sort()
}

describe("robots.txt закрывает всю приватную зону", () => {
  it("список непустой и лендинг в нём не значится", () => {
    const list = disallowList()
    expect(list.length, "обработчик не вырезал список — гейт сломан").toBeGreaterThanOrEqual(13)
    expect(list).not.toContain("/")
    expect(list).not.toContain("*")
  })

  it("каждый приватный маршрут запрещён к индексации", () => {
    const list = disallowList()
    const publicRoutes = PUBLIC_ROUTES as readonly string[]
    const missing = pageRoutes()
      .filter((route) => !publicRoutes.includes(route))
      .filter((route) => !list.includes(route))
    expect(missing, `не закрыто от индексации: ${missing.join(", ")}`).toEqual([])
  })

  it("в списке нет пунктов, под которые нет маршрута", () => {
    const routes = pageRoutes()
    const stale = disallowList().filter((entry) => !routes.includes(entry))
    expect(stale, `устаревшие префиксы в robots.txt: ${stale.join(", ")}`).toEqual([])
  })

  it("гейт видит подсаженный дырявый список (самопроверка)", () => {
    const planted = ["dashboard", "deals", "leads", "settings"].map((s) => `/${s}`)
    const all = pageRoutes()
    const privateRoutes = all.filter((r) => !(PUBLIC_ROUTES as readonly string[]).includes(r))
    const leaks = privateRoutes.filter((r) => !planted.includes(r))
    expect(leaks.length, "подсадка закрыла не все маршруты — детектор молчит").toBeGreaterThan(0)
    expect(leaks).toContain("/tasks")
    expect(leaks).not.toContain("/leads")
  })

  it("/leads закрыт — это тот маршрут, который выпадал", () => {
    expect(disallowList()).toContain("/leads")
  })
})
