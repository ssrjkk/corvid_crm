import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { AUTH_ROUTES, PUBLIC_ROUTES, decideGuard, isPublicRoute } from "@/lib/route-guard"

/**
 * Гейт #186 (волна 5, план §2): класс «страница группы позабыта в списке
 * защищённых» закрыт structural-но — `src/proxy.ts` больше не держит свой
 * список, а записанное в план наблюдение («гость на `/leads` видит
 * «Загрузка…» ~5 s») проверено не глазами, а обходом диска.
 *
 * Проверка двусторонняя, потому что fail-closed ломается в обе стороны:
 * новый маршрут вне `(dashboard)` молча становится закрытым (пользователь
 * получает редирект со своей публичной страницы), а новый маршрут внутри
 * `(dashboard)` обязан быть закрыт автоматически — иначе это ровно тот
 * `/leads`, который и привёл к переписыванию границы.
 */

const APP = path.join(process.cwd(), "src", "app")

type Discovered = { route: string; underDashboard: boolean }

function walk(dir: string, prefix: string, underDashboard: boolean): Discovered[] {
  const out: Discovered[] = []
  // Проверка для самой директории: корневой `src/app/page.tsx` — это `/`,
  // и в рекурсии по подкаталогам он бы потерялся.
  if (fs.existsSync(path.join(dir, "page.tsx"))) {
    out.push({ route: prefix === "" ? "/" : prefix, underDashboard })
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const isGroup = entry.name.startsWith("(") && entry.name.endsWith(")")
    const segment = isGroup ? "" : "/" + entry.name
    const childDashboard = entry.name === "(dashboard)" ? true : underDashboard
    out.push(...walk(path.join(dir, entry.name), prefix + segment, childDashboard))
  }
  return out
}

const discovered = walk(APP, "", false)
const dashboardRoutes = discovered.filter((d) => d.underDashboard)
const outsideRoutes = discovered.filter((d) => !d.underDashboard).map((d) => d.route)

/** `[id]` превращается в конкретный адрес: проверка идёт по фактическому pathname. */
function concrete(route: string): string {
  return route.replace(/\[[^\]]+\]/g, "rec-1")
}

describe("Граница маршрутов закрыта по умолчанию (#186)", () => {
  it("сканер видит страницы на диске, а не пустой список", () => {
    // Пустой `dashboardRoutes` сделал бы каждую проверку ниже ложно-зелёной:
    // тот же класс, что в nav-map-coverage.test.ts и field-naming-source.test.ts.
    expect(discovered.length).toBeGreaterThanOrEqual(21)
    expect(dashboardRoutes.length).toBeGreaterThanOrEqual(18)
    expect(dashboardRoutes.some((d) => d.route === "/leads")).toBe(true)
  })

  it("публичными объявлены ровно существующие страницы вне группы", () => {
    expect([...outsideRoutes].sort()).toEqual([...PUBLIC_ROUTES].sort())
    for (const route of PUBLIC_ROUTES) {
      expect(isPublicRoute(route)).toBe(true)
    }
    expect(isPublicRoute("/leads")).toBe(false)
    expect(isPublicRoute("/deals/rec-1")).toBe(false)
  })

  it("каждая страница группы требует сессию — в том числе детальные и вложенные", () => {
    const leaks = dashboardRoutes
      .map((d) => concrete(d.route))
      .filter((pathname) => decideGuard(pathname, false).action !== "redirect")
      .map((pathname) => `${pathname} → ${JSON.stringify(decideGuard(pathname, false))}`)
    expect(leaks).toEqual([])
  })

  it("детальный адрес закрыт так же, как список", () => {
    // Регресс на «префикс есть, а вложенный путь мимо»: `/leads` и `/deals/x`.
    expect(decideGuard("/deals/some-uuid", false)).toEqual({ action: "redirect", to: "/sign-in" })
    expect(decideGuard("/tasks/board", false)).toEqual({ action: "redirect", to: "/sign-in" })
    expect(decideGuard("/leads", false)).toEqual({ action: "redirect", to: "/sign-in" })
  })

  it("валидная сессия не редиректит, а гостевые страницы доступны обоим", () => {
    expect(decideGuard("/leads", true)).toEqual({ action: "next" })
    expect(decideGuard("/dashboard", true)).toEqual({ action: "next" })
    expect(decideGuard("/", true)).toEqual({ action: "next" })
    expect(decideGuard("/", false)).toEqual({ action: "next" })
  })

  it("страницы входа: гость входит, с сессией — уходит на дашборд", () => {
    expect([...AUTH_ROUTES].sort()).toEqual(["/sign-in", "/sign-up"])
    expect(decideGuard("/sign-in", false)).toEqual({ action: "next" })
    expect(decideGuard("/sign-up", false)).toEqual({ action: "next" })
    expect(decideGuard("/sign-in", true)).toEqual({ action: "redirect", to: "/dashboard" })
  })
})

/**
 * Обратная сторона той же границы: закрытие «по умолчанию» закрыло не только
 * страницы, но и то, что публично по устройству. Замер 2026-12-02 на живом
 * билде: `/robots.txt`, `/opengraph-image`, `/icon.svg`, `/apple-icon.png`,
 * `/corvid-logo.svg`, `/fonts/…`, `/screenshots/…` отдавали гостю 307 на вход,
 * то есть поисковик терял robots.txt, превью-бот — OG-картинку, а лендинг —
 * собственные скриншоты. Список сверяется с диском, поэтому новый файл в
 * `public/` или новый метаданный маршрут в корне `src/app` требует решения
 * здесь, а не молча ломает витрину.
 *
 * `favicon.ico` в списке нет намеренно: он исключён из `config.matcher`
 * (`src/proxy.ts`), то есть граница его вообще не видит. Живой ответ 200
 * проверяется браузером — `e2e/guest-guard.spec.ts`.
 */

/** Конвенция имён метаданных Next: файл корня app/ → адрес без расширения. */
const META_NAMES = [
  "robots",
  "sitemap",
  "manifest",
  "opengraph-image",
  "twitter-image",
  "icon",
  "apple-icon",
]
const META_EXT = new Set(["ts", "tsx", "js", "jsx", "svg", "png", "ico", "jpg", "jpeg"])

function metadataUrl(fileName: string): string | null {
  const dot = fileName.lastIndexOf(".")
  if (dot < 1) return null
  const name = fileName.slice(0, dot)
  const ext = fileName.slice(dot + 1)
  if (!META_NAMES.includes(name) || !META_EXT.has(ext)) return null
  if (name === "robots") return "/robots.txt"
  if (name === "sitemap") return "/sitemap.xml"
  if (name === "manifest") return "/manifest.webmanifest"
  if (name === "opengraph-image" || name === "twitter-image") return `/${name}`
  return `/${name}.${ext}`
}

function publicFileUrls(): string[] {
  const urls: string[] = []
  for (const entry of fs.readdirSync(path.join(process.cwd(), "public"), {
    withFileTypes: true,
  })) {
    urls.push(entry.isDirectory() ? `/${entry.name}/sample.png` : `/${entry.name}`)
  }
  for (const file of fs.readdirSync(APP)) {
    const url = metadataUrl(file)
    if (url) urls.push(url)
  }
  return urls
}

describe("Публичные файлы не закрыты вместе со страницами (#186)", () => {
  it("сканер видит и статику, и метаданные", () => {
    const urls = publicFileUrls()
    expect(urls.length).toBeGreaterThanOrEqual(6)
    expect(urls).toContain("/robots.txt")
    expect(urls).toContain("/opengraph-image")
  })

  it("каждый файл public/ и метаданный маршрут корня app/ открыт гостю", () => {
    const closed = publicFileUrls()
      .filter((url) => decideGuard(url, false).action !== "next")
      .map((url) => `${url} → ${JSON.stringify(decideGuard(url, false))}`)
    expect(closed).toEqual([])
  })

  it("префикс статики не превращается в префикс страниц", () => {
    // Сосед по алфавиту, а не содержимое каталога: `/fontsspy`, `/screenshotsX`.
    expect(isPublicRoute("/fontsspy")).toBe(false)
    expect(isPublicRoute("/screenshotsX/leads")).toBe(false)
    expect(isPublicRoute("/corvid-logo.svg.evil")).toBe(false)
    expect(isPublicRoute("/fonts/unbounded.ttf")).toBe(true)
  })

  it("адрес с «..» не пользуется префиксом public/", () => {
    // Граница не должна зависеть от того, нормализовал ли путь роутер: у нас
    // такой адрес уходит в защищённый случай, а не в `next`.
    expect(decideGuard("/screenshots/../leads", false)).toEqual({
      action: "redirect",
      to: "/sign-in",
    })
    expect(decideGuard("/fonts/../../deals", false)).toEqual({
      action: "redirect",
      to: "/sign-in",
    })
  })
})
