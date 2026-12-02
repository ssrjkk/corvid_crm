import { expect, test } from "@playwright/test"

/**
 * Гейт #186 (волна 5, план §2): граница маршрутов проверяет сессию, а не
 * наличие cookie.
 *
 * Проекту `guard` в playwright.config.ts намеренно не выставлен `storageState`
 * — это единственный спек, который смотрит на приложение глазами гостя.
 * Раньше `src/proxy.ts` решал по факту существования `better-auth.session_token`,
 * поэтому любая подделанная строка в cookie открывала оболочку дашборда, а на
 * `/leads` — «Загрузка…» ~5 s (побочный замер волны 2). Тест №2 ловит именно
 * это: вернуть presence-only проверку → красное.
 */

const PROTECTED = [
  "/dashboard",
  "/leads",
  "/deals",
  "/deals/schovayut-id-takogo-net",
  "/invoices",
  "/contacts",
  "/companies",
  "/activities",
  "/tasks",
  "/tasks/board",
  "/calendar",
  "/projects",
  "/settings",
]

test("гость уходит со всех защищённых страниц на вход", async ({ page }) => {
  for (const path of PROTECTED) {
    await page.goto(path, { waitUntil: "commit" })
    await expect(page, `${path} пустил гостя`).toHaveURL(/\/sign-in(\?|$)/)
  }
  // Редирект обязан приводить на живую форму, а не на пустой экран.
  await expect(page.getByRole("heading", { name: /Вход/i })).toBeVisible()
})

test("подделанная cookie не является сессией", async ({ page }) => {
  await page.goto("/", { waitUntil: "commit" })
  const origin = new URL(page.url()).origin
  await page.context().addCookies([
    { name: "better-auth.session_token", value: "fake-session-token", url: origin },
  ])
  for (const path of ["/dashboard", "/leads", "/settings"]) {
    await page.goto(path, { waitUntil: "commit" })
    await expect(page, `поддельный cookie открыл ${path}`).toHaveURL(/\/sign-in(\?|$)/)
  }
})

test("публичные маршруты остаются доступны без сессии", async ({ page }) => {
  await page.goto("/", { waitUntil: "commit" })
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole("main")).toBeVisible()
  await page.goto("/sign-in", { waitUntil: "commit" })
  await expect(page).toHaveURL(/\/sign-in$/)
})

/**
 * Публичные файлы — вторая половина той же границы. Замер 2026-12-02 на билде
 * до `PUBLIC_METADATA_PATHS`/`PUBLIC_ASSET_PREFIXES`: все семь адресов ниже
 * отвечали 307 на `/sign-in`, то есть поисковик терял robots.txt, превью-бот —
 * OG-картинку, а лендинг — свои скриншоты и логотип. Проверка идёт по
 * content-type, а не по статусу: `request.get` сам доходит редирект до 200, и
 * html вместо png означал бы ровно исходный дефект.
 */
const PUBLIC_FILES: [string, RegExp][] = [
  ["/robots.txt", /text\/plain/],
  ["/opengraph-image", /image\/png/],
  ["/icon.svg", /image\/svg\+xml/],
  ["/apple-icon.png", /image\/png/],
  ["/corvid-logo.svg", /image\/svg\+xml/],
  ["/screenshots/pipeline.png", /image\/png/],
  ["/favicon.ico", /image\//],
]

test("публичные файлы отдаются гостю, а не редиректятся на вход", async ({ request }) => {
  for (const [path, contentType] of PUBLIC_FILES) {
    const res = await request.get(path)
    expect(res.status(), `${path} не 200`).toBe(200)
    const type = res.headers()["content-type"] ?? ""
    expect(type, `${path} отдал ${type} вместо картинки/текста`).toMatch(contentType)
  }
  const robots = await (await request.get("/robots.txt")).text()
  expect(robots).toContain("Disallow: /dashboard")
})

/**
 * Префикс статики не должен становиться дверью в приватную зону. Браузер
 * нормализует «..» сам, поэтому сюда попадает ровно то, что умеет клиент;
 * не-normalизованный адрес закреплен юнитом (`tests/unit/route-guard.test.ts`).
 */
test("путь через public/ не открывает защищённую страницу", async ({ page }) => {
  for (const path of ["/screenshots/../leads", "/fonts/../../deals", "/screenshots/%2e%2e/tasks"]) {
    await page.goto(path, { waitUntil: "commit" })
    await expect(page, `${path} пустил гостя в приватную зону`).toHaveURL(/\/sign-in(\?|$)/)
  }
})

test("войдя, на /sign-in обратно не попадает", async ({ browser }) => {
  // Сессия берётся из файла, который создаёт проект `setup`: своих логинов у
  // спека нет, чтобы не упираться в rate-limit better-auth (см. конфиг).
  const context = await browser.newContext({ storageState: "e2e/.auth.json" })
  const page = await context.newPage()
  await page.goto("/sign-in", { waitUntil: "commit" })
  await expect(page).toHaveURL(/\/dashboard$/)
  await context.close()
})
