import { expect, test, type APIRequestContext, type Page } from "@playwright/test"
import { readFileSync } from "node:fs"
import { basename, resolve } from "node:path"
import { format } from "date-fns"
import { ru } from "date-fns/locale"
import robotsHandler from "../src/app/robots"
import { dealStatusLabels, formatMoney, formatMonthLabel } from "../src/lib/labels"
import { CSP_HEADER, SRI_ALGORITHM } from "../next.config"
import { listAll, unwrap } from "./trpc-list"

/**
 * Утверждения про покрытие SRI живут в двух README и в разных формулировках.
 * Пары читаются в одном порядке: `/dashboard`, `/`, таблицы стилей.
 */
const SRI_DOCS = [
  { file: resolve("README.ru.md"), re: /(\d+) из (\d+)/g },
  { file: resolve("README.md"), re: /(\d+) of (\d+)/g },
]

/**
 * Число inline-скриптов гидрации — единственное обоснование `'unsafe-inline'` в CSP.
 * Оба README называют его в своей формулировке; порядок чисел одинаковый: `/dashboard`, `/`.
 */
const INLINE_DOCS = [
  { file: resolve("README.md"), re: /(\d+) on `\/dashboard`, (\d+) on/ },
  { file: resolve("README.ru.md"), re: /(\d+) на `\/dashboard` и (\d+) на/ },
]

async function expectNoPageOverflow(page: Page) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }))
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth + 1)
}

test.describe("Публичные страницы и гость", () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test("лендинг показывает бренд, кнопки и авторство", async ({ page }) => {
    await page.goto("/")
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Corvid")
    await expect(page.getByText("© 2026 ssrjkk · Corvid CRM")).toBeVisible()
  })

  test("защищённый маршрут без сессии отправляет на вход", async ({ page }) => {
    await page.goto("/dashboard")
    await expect(page).toHaveURL(/\/sign-in/)
  })

  test("неверный пароль показывает тост и остаётся на входе (без alert)", async ({ page }) => {
    await page.goto("/sign-in")
    await page.getByPlaceholder("Email").fill("test@corvid.dev")
    await page.getByPlaceholder("Пароль").fill("WrongPass123!")
    await page.getByRole("button", { name: "Войти" }).click()
    // Регресс V25: better-auth ошибки локализованы (было "Invalid email or password").
    await expect(page.getByText("Неверная почта или пароль")).toBeVisible()
    await expect(page).toHaveURL(/\/sign-in/)
  })

  test("запрос, который не дошёл, не оставляет кнопку занятой навсегда", async ({ page }) => {
    // Волна UI/state: `setLoading(false)` стояло только в колбэке `onError`.
    // У брошенного fetch объекта ошибки better-auth нет — колбэк не вызывается,
    // и кнопка оставалась «Вход…» заблокированной до перезагрузки страницы:
    // ни причины отказа, ни возможности повторить.
    await page.route("**/api/auth/sign-in/email", (route) => route.abort("connectionreset"))
    await page.goto("/sign-in")
    await page.getByPlaceholder("Email").fill("test@corvid.dev")
    await page.getByPlaceholder("Пароль").fill("Test12345!")
    await page.getByRole("button", { name: "Войти" }).click()
    await expect(page.getByText("Ошибка аутентификации. Попробуйте ещё раз")).toBeVisible()
    // Кнопка снова «Войти» и доступна — форма пригодна к повторной попытке.
    await expect(page.getByRole("button", { name: "Войти" })).toBeEnabled()
    await expect(page.getByRole("button", { name: "Вход…" })).toHaveCount(0)
    await expect(page).toHaveURL(/\/sign-in/)
  })

  test("security-заголовки и SRI отдаются сервером (регресс V22, #178)", async ({ request, browser }) => {
    const res = await request.get("/")
    expect(res.headers()["x-frame-options"]).toBe("DENY")
    expect(res.headers()["x-content-type-options"]).toBe("nosniff")
    expect(res.headers()["referrer-policy"]).toBe("strict-origin-when-cross-origin")
    expect(res.headers()["permissions-policy"]).toContain("camera=()")
    // #178: раньше здесь был единственный `toContain("default-src 'self'")`, и по этой
    // проверке README утверждал «script-src self, SRI-хеши на чанках». Живой заголовок
    // отдаёт `script-src 'self' 'unsafe-inline'`, а integrity носят не все чанки.
    // Равенство строке из next.config закрывает и потерю директивы, и подмену значения.
    expect(res.headers()["content-security-policy"]).toBe(CSP_HEADER)
    expect(CSP_HEADER).toContain("frame-ancestors 'none'")
    expect(CSP_HEADER).toContain("script-src 'self' 'unsafe-inline'")
    expect(res.headers()["content-security-policy"]).not.toContain("unsafe-eval")

    const html = await res.text()
    const chunks = html.match(/<script\b[^>]*\bsrc=[^>]*>/g) ?? []
    const hashed = chunks.filter((s) => /\bintegrity=/.test(s))
    expect(chunks.length, "в HTML нет внешних чанков — селектор больше не находит script src").toBeGreaterThan(0)
    expect(hashed.length, `SRI молчит: integrity нет ни у одного из ${chunks.length} чанков`).toBeGreaterThan(0)
    for (const s of hashed) expect(s).toContain(`integrity="${SRI_ALGORITHM}-`)
    console.log(`SRI: ${hashed.length}/${chunks.length} внешних чанков с integrity=${SRI_ALGORITHM}`)

    // #174: оба README называют покрытие SRI числами («6 из 21 на /dashboard, 6 из 15
    // на /, 0 из 1 стиль»), а до этой строки тест проверял только «хеши вообще есть».
    // Пары сверяются с живым прогоном этой же сборки: сдвинулась сборка — сдвигается и
    // проза, а не остаётся враньё с датой «измерено». Дашборд берётся из сессии
    // setup-проекта: этот describe гостевой, без storageState сюда попадает /sign-in.
    // Замер — по HTML-ответу сервера, а не по живому DOM: `page.content()`
    // снимается в момент гидрации, и лениво подгруженные чанки попадают в него
    // или нет (6/21 против 6/23 на разных прогонах). Документ утверждает,
    // СКОЛЬКО чанков с integrity отдаёт сервер, — ровно это и измеряется;
    // `/` выше берётся тем же способом (request.get), иначе пары несопоставимы.
    const admin = await browser.newContext({ storageState: resolve("e2e/.auth.json") })
    const adminPage = await admin.newPage()
    const dashRes = await adminPage.goto("/dashboard")
    expect(dashRes, "переход на /dashboard не вернул HTTP-ответ").not.toBeNull()
    await expect(adminPage).toHaveURL(/\/dashboard/)
    const dashHtml = await dashRes!.text()
    const dashChunks = dashHtml.match(/<script\b[^>]*\bsrc=[^>]*>/g) ?? []
    const dashHashed = dashChunks.filter((s) => /\bintegrity=/.test(s))
    const sheets = dashHtml.match(/<link\b[^>]*\brel="stylesheet"[^>]*>/g) ?? []
    const sheetHashed = sheets.filter((s) => /\bintegrity=/.test(s))
    console.log(
      `SRI: /dashboard ${dashHashed.length}/${dashChunks.length}, / ${hashed.length}/${chunks.length}, стили ${sheetHashed.length}/${sheets.length}`,
    )
    await admin.close()

    const live: Array<[number, number]> = [
      [dashHashed.length, dashChunks.length],
      [hashed.length, chunks.length],
      [sheetHashed.length, sheets.length],
    ]
    for (const doc of SRI_DOCS) {
      const src = readFileSync(doc.file, "utf8")
      const at = src.indexOf("Experimental `sri`")
      expect(at, `${basename(doc.file)}: пропал пункт про Experimental \`sri\` — правь гейт`).toBeGreaterThan(-1)
      // Только это предложение: «N of M» встречается и в других абзацах.
      const sentence = src.slice(at, src.indexOf(".", at))
      const claimed = [...sentence.matchAll(doc.re)].map((m) => [Number(m[1]), Number(m[2])] as [number, number])
      expect(claimed.length, `${basename(doc.file)}: в пункте про SRI не три пары чисел`).toBe(3)
      expect(claimed, `${basename(doc.file)}: покрытие SRI в прозе ≠ живой замер`).toEqual(live)
    }

    // #174: «script-src unsafe-inline нужен, потому что Next сам льёт инлайн-скрипты» —
    // единственное обоснование дыры в CSP, и оно называет числа (16 и 19). До этой строки
    // они жили в обоих README без проверки: сборка меняется, обоснование остаётся враньём.
    const inlineRe = /<script(?![^>]*\bsrc=)[^>]*>/g
    const dashInline = (dashHtml.match(inlineRe) ?? []).length
    const homeInline = (html.match(inlineRe) ?? []).length
    console.log(`инлайн-скрипты: /dashboard ${dashInline}, / ${homeInline}`)
    for (const doc of INLINE_DOCS) {
      const claim = readFileSync(doc.file, "utf8").match(doc.re)
      expect(claim, `${basename(doc.file)}: пропало число инлайн-скриптов — правь гейт`).toBeTruthy()
      expect(
        [Number(claim![1]), Number(claim![2])],
        `${basename(doc.file)} обещает ${claim![1]}/${claim![2]} инлайн-скриптов, живой замер ${dashInline}/${homeInline}`,
      ).toEqual([dashInline, homeInline])
    }
  })

  // #186 (волна 5): гость на неизвестном адресе уходит на вход, а не видит
  // брендированную 404. Это не «забытая страница», а сознательная граница:
  // «такой страницы нет» и «эта страница приватна» должны выглядеть для
  // незнакомца одинаково, иначе адресная строка становится оракулом
  // существующих маршрутов. Сама 404 проверена в авторизованной зоне ниже —
  // там, где она действительно рендерится.
  test("неизвестный маршрут гостя ведёт на вход, а не на 404", async ({ page }) => {
    await page.goto("/this-page-does-not-exist")
    await expect(page).toHaveURL(/\/sign-in(\?|$)/)
  })

  test("визитка: OG-мета и robots.txt отдаются (регресс V30)", async ({ request }) => {
    const home = await request.get("/")
    const html = await home.text()
    expect(html).toContain('property="og:title"')
    expect(html).toContain('property="og:image"')
    expect(html).toContain('name="twitter:card"')

    // OG-изображение рендерится next/og в статический маршрут.
    const og = await request.get("/opengraph-image")
    expect(og.status()).toBe(200)
    expect(og.headers()["content-type"]).toContain("image/png")

    // Приватная зона закрыта от индексации, лендинг открыт. Две точечные
    // проверки (`/dashboard`, `/sign-in`) ловили только полное отсутствие
    // файла: `/leads` выпал из списка и выглядел зелёным. Юнит-гейт
    // `tests/unit/robots-routes.test.ts` сверяет список с диском, этот шаг
    // закрывает вторую половину — собранный сервер отдаёт ровно тот список,
    // а не его часть.
    const robots = await request.get("/robots.txt")
    expect(robots.status()).toBe(200)
    const robotsText = await robots.text()
    const rules = robotsHandler().rules as unknown as { disallow: string[] }[]
    const disallow = rules[0].disallow
    expect(disallow.length).toBeGreaterThanOrEqual(13)
    for (const prefix of disallow) {
      expect(robotsText, `сервер не отдаёт Disallow: ${prefix}`).toContain(`Disallow: ${prefix}`)
    }
    expect(robotsText).not.toContain("Disallow: /$")
  })

  // Гостевой экран: `/sign-in` доступен без сессии, поэтому заголовок вкладки
  // проверяется именно здесь — в авторизованном описании редирект не даст
  // увидеть именно страницу входа.
  test("страница входа названа входом, а не лендингом", async ({ page }) => {
    await page.goto("/sign-in")
    await expect(page).toHaveTitle("Вход · Corvid CRM")
  })

  // V39: публичный sign-up выключен в better-auth навсегда — аккаунты
  // создаёт мастер первого запуска или ADMIN в Настройках.
  test("публичная регистрация закрыта и не создаёт сессию", async ({ request }) => {
    const res = await request.post("/api/auth/sign-up/email", {
      data: {
        name: "Атакующий",
        email: "attacker-177@example.test",
        password: "Attack12345!",
      },
    })
    expect(res.status(), `ответ не 400: ${await res.text()}`).toBe(400)
    expect((await res.json()).code).toBe("EMAIL_PASSWORD_SIGN_UP_DISABLED")
    // Отказ не должен никого логинить.
    expect(res.headers()["set-cookie"] ?? "").not.toContain("better-auth.session_token")
  })

  test("/sign-up после настройки объясняет, что регистрация закрыта", async ({ page }) => {
    await page.goto("/sign-up")
    await expect(page.getByRole("heading", { name: "Регистрация закрыта" })).toBeVisible()
    await expect(page.getByPlaceholder("Имя")).toHaveCount(0)
    const signIn = page.getByRole("link", { name: "Войти" })
    await expect(signIn).toBeVisible()
    await signIn.click()
    await expect(page).toHaveURL(/\/sign-in$/)
  })
})

test.describe("Авторизованная зона (сессия из setup-проекта, один логин на сьют)", () => {
  test("дашборд открывается с данными", async ({ page }) => {
    await page.goto("/dashboard")
    await expect(page.getByRole("heading", { name: "Дашборд" })).toBeVisible()
    await expect(page.getByText("На сумму")).toBeVisible()
  })

  /**
   * Заголовки вкладок, обход клавиатурой и семантика меню (волна публичных
   * границ).
   *
   * Гейты `tests/unit/route-titles.test.ts` и `tests/unit/theme-color.test.ts`
   * читают дерево — то есть проверяют намерение. Здесь проверяется то, что
   * видит браузер: собранный сервер отдаёт свой заголовок на каждый раздел,
   * а первый Tab с чистого экрана уходит в обходной переход, а не в пункты
   * меню.
   */
  test("разделы различимы по заголовку вкладки", async ({ page }) => {
    const titles = new Map<string, string>()
    for (const [route, label] of [
      ["/dashboard", "Дашборд"],
      ["/invoices", "Счета"],
      ["/tasks/board", "Доска задач"],
    ] as const) {
      await page.goto(route)
      await expect(page, `${route}: вкладка не названа разделом`).toHaveTitle(
        `${label} · Corvid CRM`
      )
      titles.set(route, await page.title())
    }
    // Анти-вакуум: три разных экрана обязаны дать три разных строки — иначе
    // проверка выше прошла бы и на едином наследуемом заголовке.
    expect(new Set(titles.values()).size, `вкладки совпали: ${[...titles.values()].join(" | ")}`).toBe(
      3
    )
  })

  test("первый Tab ведёт в обходной переход, Enter — в содержимое", async ({ page }) => {
    await page.goto("/dashboard")
    await page.keyboard.press("Tab")
    const skip = page.getByRole("link", { name: "К основному содержимому" })
    await expect(skip, "первый фокус — не на обходном переходе").toBeFocused()
    await expect(skip).toBeVisible()
    await page.keyboard.press("Enter")
    await expect(page).toHaveURL(/#main$/)
    // Критерий — куда идёт следующий Tab, а не `document.activeElement`: замер
    // на собранном сервере показал, что после перехода по фрагменту Chromium
    // оставляет activeElement на `<body>` и лишь переносит точку обхода. То
    // есть проверка «фокус стал #main» красная на исправленном коде, а вот эта
    // — красная ровно тогда, когда пользователю снова придётся идти через меню.
    await page.keyboard.press("Tab")
    const where = await page.evaluate(() => {
      const el = document.activeElement
      return { inMain: !!el?.closest("#main"), inAside: !!el?.closest("aside") }
    })
    expect(where, `после обхода точка фокуса ушла в ${JSON.stringify(where)}`).toEqual({
      inMain: true,
      inAside: false,
    })
  })

  test("меню разделов названо, группы — списки", async ({ page }) => {
    await page.goto("/dashboard")
    const menu = page.getByRole("navigation", { name: "Разделы" })
    await expect(menu).toBeVisible()
    await expect(menu.getByRole("link", { name: "Счета" })).toBeVisible()
    // Подмена `<ul>` на `<div>` оставила бы тот же экран и те же ссылки, но
    // группа перестала бы оглашаться — счёт списков ловит это, а axe нет.
    expect(await menu.getByRole("list").count(), "группы меню перестали быть списками").toBe(5)
  })

  // Брендированная 404 живёт внутри авторизованной зоны: гость на том же
  // адресе получает вход (см. «неизвестный маршрут гостя» выше).
  test("404 — брендированная страница с семантическим h1", async ({ page }) => {
    await page.goto("/this-page-does-not-exist")
    await expect(page.getByRole("heading", { level: 1, name: "Страница не найдена" })).toBeVisible()
    await expect(page.getByRole("link", { name: "К дашборду" })).toBeVisible()
  })

  test("счета: список с INV-0001 и переход к печатной форме", async ({ page }) => {
    await page.goto("/invoices")
    await expect(page.getByRole("heading", { name: "Счета" })).toBeVisible()
    const invoiceLink = page.getByText("INV-0001").first()
    if (await invoiceLink.isVisible()) {
      await invoiceLink.click()
      await expect(page.getByText("Позиции счёта")).toBeVisible()
      await expect(page.getByText("Итого к оплате")).toBeVisible()
    }
  })

  test("печать счёта: в print-медиа скрывается сайдбар", async ({ page }) => {
    await page.goto("/invoices")
    const invoiceLink = page.getByText("INV-0001").first()
    await invoiceLink.click()
    await expect(page.getByText("Позиции счёта")).toBeVisible()

    await page.emulateMedia({ media: "print" })
    const asideDisplay = await page.locator("aside").evaluate(
      (el) => getComputedStyle(el).display
    )
    expect(asideDisplay).toBe("none")
  })

  test("CSP не ломает приложение: гидрация, tRPC, графики без нарушений политики", async ({ page }) => {
    const violations: string[] = []
    page.on("console", (msg) => {
      if (msg.type() === "error" && /Content Security Policy|Refused to/i.test(msg.text())) {
        violations.push(msg.text())
      }
    })

    // Дашборд: данные «На сумму» приходят клиентским tRPC-запросом,
    // графики recharts — чистый клиентский рендер. Если CSP режет скрипты —
    // оба признака отсутствуют и тест падает.
    await page.goto("/dashboard")
    await expect(page.getByText("На сумму")).toBeVisible()
    await expect(page.locator("svg.recharts-surface").first()).toBeVisible()

    // Лендинг (статический prerender) — тоже без нарушений
    await page.goto("/")
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Corvid")

    expect(violations).toEqual([])
  })
})

/**
 * W1: сетевой сбой tRPC никогда не долетает до app/error.tsx — TanStack Query
 * гасит его в себе. Значит страница обязана сама отличать «сервер не ответил»
 * от «в базе пусто». abort() — ровно то, что видит пользователь при лёгшем
 * сервере; ответ бандлится httpBatchLink-ом в один путь вида
 * /api/trpc/deals.getAll,analytics.getSummary, поэтому имена разбираем по запятым.
 */
async function blockTrpcProc(page: Page, proc: string) {
  await page.route("**/api/trpc/**", async (route) => {
    const path = new URL(route.request().url()).pathname
    const names = (path.split("/api/trpc/")[1] ?? "").split(",")
    if (names.includes(proc)) await route.abort()
    else await route.fallback()
  })
}

// Next рендерит собственный пустой <div role="alert"> (route announcer), поэтому
// «единственный alert на странице» — неправда; выбираем блок по его тексту.
function queryError(page: Page, subject: string) {
  return page.getByRole("alert").filter({ hasText: `Не удалось загрузить ${subject}` })
}

/**
 * Задержка вместо обрыва: `isError` наступает, когда сервер ответил плохо, а
 * `isLoading` живёт всё время до первого байта. Именно в этом окне экран и врёт
 * правдоподобным нулём — пустая CRM и незакрытый запрос выглядят одинаково.
 */
async function delayTrpcProc(page: Page, proc: string, ms: number) {
  await page.route("**/api/trpc/**", async (route) => {
    const path = new URL(route.request().url()).pathname
    const names = (path.split("/api/trpc/")[1] ?? "").split(",")
    if (!names.includes(proc)) return route.fallback()
    await new Promise((resolve) => setTimeout(resolve, ms))
    await route.fallback()
  })
}

test.describe("Состояния ошибок запросов (регресс W1)", () => {
  test("сбой deals.getAll — блок ошибки, а не «Сделок пока нет»; «Повторить» лечит", async ({ page }) => {
    await blockTrpcProc(page, "deals.getAll")
    await page.goto("/deals")
    // Ретраи TanStack (3 с backoff) = ~7с, поэтому таймаут выше дефолтных 5с.
    const alert = queryError(page, "сделки")
    await expect(alert).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText("Сделок пока нет — создайте первую")).toHaveCount(0)
    await expect(page.getByText("Загрузка сделок…")).toHaveCount(0)

    await page.unroute("**/api/trpc/**")
    await alert.getByRole("button", { name: "Повторить" }).click()
    await expect(alert).toHaveCount(0)
    await expect(page.getByText("Загрузка сделок…")).toHaveCount(0)
  })

  test("сбой аналитики: на карточках прочерк, а не ноль, и нет ложной суммы", async ({ page }) => {
    await blockTrpcProc(page, "analytics.getSummary")
    await page.goto("/dashboard")
    await expect(queryError(page, "сводку")).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText("—", { exact: true }).first()).toBeVisible()
    await expect(page.getByText(/^На сумму/)).toHaveCount(0)
  })

  test("сбой этапов на настройках: счётчик «—», а не правдоподобный ноль", async ({ page }) => {
    await blockTrpcProc(page, "pipeline.getStages")
    await page.goto("/settings")
    await expect(page.getByText("Этапы воронки (—)")).toBeVisible({ timeout: 20_000 })
    // Таймаут не дефолтный: прочерк теперь закрывает и загрузку, поэтому он
    // появляется раньше, чем TanStack израсходует ретраи (3 с backoff ≈ 7с).
    // Ждём именно блок ошибки — иначе проверка спотыкается о собственное
    // правдоподобное «—».
    await expect(queryError(page, "этапы воронки")).toBeVisible({ timeout: 20_000 })
  })
})

test.describe("Счётчики до ответа сервера (регресс волны UI)", () => {
  const statCard = (page: Page, title: string) =>
    page
      .locator("[data-slot=card]")
      .filter({ has: page.locator(`[data-slot=card-title]:text-is("${title}")`) })

  test("пока сводка в пути — на карточках прочерк, а не ноль", async ({ page }) => {
    await delayTrpcProc(page, "analytics.getSummary", 2500)
    await page.goto("/dashboard")

    // Окно «ещё не приехало» ловится до истечения задержки: если карточка
    // успевает показать число, значит она показывает догадку, а не данные.
    for (const title of ["Сделки", "Активные задачи", "Контакты", "Проекты в работе"]) {
      const value = statCard(page, title).locator("[data-slot=card-content]")
      await expect(value).toContainText("—", { timeout: 3_000 })
      await expect(value).not.toContainText("0")
    }
    await expect(page.getByText(/^На сумму/)).toHaveCount(0)

    // Прочерк — не приговор: как только сводка пришла, числа обязаны появиться.
    await expect(statCard(page, "Сделки").locator("[data-slot=card-content]")).not.toContainText(
      "—",
      { timeout: 25_000 }
    )
    await expect(page.getByText(/^На сумму/).first()).toBeVisible()
  })

  test("пока этапы и поля в пути — их счётчики пусты, а не нулевые", async ({ page }) => {
    // Оба запроса задерживаются отдельно: `page.route` на один путь складывается
    // через `fallback()`, поэтому второй обработчик не глушит первый.
    await delayTrpcProc(page, "pipeline.getStages", 2500)
    await delayTrpcProc(page, "customFields.getAll", 2500)
    await page.goto("/settings")
    await expect(page.getByText("Этапы воронки (—)")).toBeVisible({ timeout: 3_000 })
    await expect(page.getByText("Этапы воронки (0)")).toHaveCount(0)
    await expect(page.getByText(/^Поля \(.+\): 0$/)).toHaveCount(0)
    await expect(page.getByText(/^Поля \(.+\): —$/)).toBeVisible()

    await expect(page.getByText("Этапы воронки (—)")).toBeHidden({ timeout: 25_000 })
    // Число после ответа — любое, включая законный ноль: в демо-базе
    // `customFields.getAll` действительно возвращает ноль полей (замер ci.db:
    // CustomField = 0, PipelineStage = 5). Требование здесь — «прочерк ушёл и
    // его заменило число», а не «чисел обязательно много».
    await expect(page.getByText(/^Этапы воронки \(\d+\)$/)).toBeVisible()
    await expect(page.getByText(/^Поля \(.+\): —$/)).toBeHidden()
    await expect(page.getByText(/^Поля \(.+\): \d+$/)).toBeVisible()
  })
})

/**
 * Карточки длинных названий заводятся через UI — значит, и убираться должны
 * сами: до этой зачистки каждый прогон оставлял в базе ещё одну компанию и ещё
 * один контакт, и к шестому прогону /companies показывал шесть одинаковых
 * карточек, на раздутом списке же делались бы замеры переполнения.
 */
const LONG_COMPANY = "ООО «Северо-Западная промышленно-производственная интеграционная компания»"
const LONG_SURNAME = "Оченьдлиннофамильная-Сверхдлинная"
const LONG_EMAIL = "anna.maria@example-production-domain.test"

async function sweepLongNames(request: APIRequestContext) {
  const companies = await listAll<{ id: string; name: string }>(request, "companies.getAll")
  for (const c of companies.filter((c) => c.name === LONG_COMPANY)) {
    await request.post("/api/trpc/companies.delete", { data: { json: { id: c.id } } })
  }
  const contacts = await listAll<{ id: string; email: string | null }>(request, "contacts.getAll")
  for (const c of contacts.filter((x) => x.email === LONG_EMAIL)) {
    await request.post("/api/trpc/contacts.delete", { data: { json: { id: c.id } } })
  }
}

test.describe("Мобильная оболочка (360px)", () => {
  test.use({ viewport: { width: 360, height: 800 } })

  test.afterEach(async ({ request }) => {
    await sweepLongNames(request)
  })

  test("контент не сжат, меню открывается и закрывается после перехода", async ({ page }) => {
    await page.goto("/dashboard")

    // Регресс: раньше сайдбар 256px оставался в потоке и сжимал контент до ~100px.
    await expect(page.locator("aside")).toBeHidden()
    const mainBox = await page.getByRole("main").boundingBox()
    expect(mainBox?.width ?? 0).toBeGreaterThan(320)

    await page.getByRole("button", { name: "Открыть меню" }).click()
    const dialog = page.getByRole("dialog", { name: "Навигация" })
    await expect(dialog).toBeVisible()

    await dialog.getByRole("link", { name: "Сделки", exact: true }).click()
    await expect(page).toHaveURL(/\/deals$/)
    await expect(dialog).toBeHidden()
  })

  test("длинные названия компаний и контактов не ломают ширину", async ({ page, request }) => {
    await sweepLongNames(request)

    await page.goto("/companies")
    await page.getByRole("button", { name: "Добавить компанию" }).click()
    const companyDialog = page.getByRole("dialog", { name: "Добавить компанию" })
    await companyDialog.getByLabel("Название *").fill(LONG_COMPANY)
    await companyDialog.getByLabel("Email").fill("long.company@example-production-domain.test")
    await companyDialog.getByLabel("Сайт").fill("https://example-production-domain.test/very/long/path")
    await companyDialog.getByRole("button", { name: "Создать" }).click()
    await expect(page.getByText("Компания создана")).toBeVisible()

    await expectNoPageOverflow(page)
    await page.getByRole("link", { name: LONG_COMPANY }).first().click()
    await expect(page.getByRole("heading", { level: 1, name: LONG_COMPANY })).toBeVisible()
    await expect(page.getByLabel("Назад")).toBeVisible()
    await expectNoPageOverflow(page)

    await page.goto("/contacts")
    await page.getByRole("button", { name: "Добавить контакт" }).click()
    const contactDialog = page.getByRole("dialog", { name: "Добавить контакт" })
    await contactDialog.getByLabel("Имя *").fill("Анна-Мария")
    await contactDialog.getByLabel("Фамилия").fill(LONG_SURNAME)
    await contactDialog.getByLabel("Email").fill(LONG_EMAIL)
    await contactDialog.getByRole("button", { name: "Создать" }).click()
    await expect(page.getByText("Контакт создан")).toBeVisible()

    await expectNoPageOverflow(page)
    await page.getByRole("link", { name: `Анна-Мария ${LONG_SURNAME}` }).first().click()
    await expect(page.getByRole("heading", { level: 1 })).toContainText(LONG_SURNAME)
    await expect(page.getByLabel("Назад")).toBeVisible()
    await expectNoPageOverflow(page)
  })

  // P4: ключевые экраны на 360px. Широкие таблицы и доски обязаны скроллиться
  // внутри своего контейнера, а не растягивать страницу целиком.
  test("ключевые страницы не дают горизонтальный скролл на 360px", async ({ page }) => {
    for (const [path, heading] of [
      ["/deals", "Сделки"],
      ["/invoices", "Счета"],
      ["/pipeline", "Воронка сделок"],
      ["/leads", "Заявки"],
      ["/settings/audit", "Журнал действий"],
      ["/calendar", "Календарь"],
    ] as const) {
      await page.goto(path)
      await expect(page.getByRole("heading", { name: heading })).toBeVisible()
      await expect(page.getByText(/[Зз]агруз/)).toHaveCount(0)
      await expectNoPageOverflow(page)
    }
  })
})

/**
 * Регресс W3: граница «сегодня» переехала на клиент, поэтому живому браузеру
 * принадлежит то, чего юнит-тест не докажет — день реально долетает до сервера
 * форматом ГГГГ-ММ-ДД (битый формат isoDaySchema отбил бы ещё до БД, и карточка
 * показала бы ошибку, а не задачи) и серверное усечение видно на экране.
 *
 * Задачи заводятся и удаляются мутациями /api/trpc: шесть форм в диалоге
 * медленнее и хрупче, а результат тот же. Предварительная и финальная
 * зачистка по префиксу убирает и остатки упавшего прошлого прогона, иначе
 * «Показаны 5 из N» разъехался бы по числу задач.
 */
const W3_PREFIX = "E2E W3 задача"

async function sweepW3(request: APIRequestContext) {
  const tasks = await listAll<{ id: string; title: string }>(request, "tasks.getAll")
  for (const t of tasks.filter((t) => t.title.startsWith(W3_PREFIX))) {
    await request.post("/api/trpc/tasks.delete", { data: { json: { id: t.id } } })
  }
}

test.describe("Виджеты задач дашборда (регресс W3)", () => {
  test.afterEach(async ({ request }) => {
    await sweepW3(request)
  })

  test("день клиента принят сервером, усечение названо, статус — по-русски", async ({ page, request }) => {
    await sweepW3(request)
    const now = new Date()
    const day = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, "0"),
      String(now.getDate()).padStart(2, "0"),
    ].join("-")

    for (let i = 0; i < 6; i++) {
      const res = await request.post("/api/trpc/tasks.create", {
        data: { json: { title: `${W3_PREFIX} ${i}`, dueDate: day } },
      })
      expect(res.ok(), await res.text()).toBe(true)
    }

    const widgetUrls: string[] = []
    page.on("request", (req) => {
      if (req.url().includes("analytics.getTaskWidgets")) widgetUrls.push(req.url())
    })

    await page.goto("/dashboard")
    const card = page.locator('[data-slot="card"]').filter({ hasText: "Задачи на сегодня" })
    await expect(card.getByText(`Показаны 5 из 6`)).toBeVisible({ timeout: 20_000 })
    await expect(card.getByText(/Не удалось загрузить/)).toHaveCount(0)

    // Ровно пять строк из шести — какая именно пятёрка вышла из сортировки по
    // одинаковому dueDate, не гарантировано, поэтому считаем видимые заголовки.
    let shown = 0
    for (let i = 0; i < 6; i++) {
      if (await card.getByText(`${W3_PREFIX} ${i}`).count()) shown += 1
    }
    expect(shown).toBe(5)

    await expect(card.getByText("К выполнению").first()).toBeVisible()
    await expect(card.getByText("TODO", { exact: true })).toHaveCount(0)

    const url = new URL(widgetUrls.at(-1) ?? "")
    const names = (url.pathname.split("/api/trpc/")[1] ?? "").replace(/\.batch$/, "").split(",")
    const slot = names.indexOf("analytics.getTaskWidgets")
    expect(slot).toBeGreaterThanOrEqual(0)
    const input = JSON.parse(url.searchParams.get("input") ?? "{}")
    expect(input[String(slot)].json).toEqual({ today: day })
  })
})

/**
 * Регресс W4: «Создана с …» и «Создана по …» обязаны отбирать строки по тому же
 * календарному дню, который напечатан в списке и в CSV. Границы раньше
 * строились из мгновенных значений (полночь UTC против локального конца суток)
 * и расходились с экраном на разницу поясов.
 */
const W4_DEAL = "E2E W4 фильтр по дням"

const isoDay = (d: Date) =>
  [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-")

test.describe("Фильтр «Создана с/по» (регресс W4)", () => {
  test("сегодняшний день в окне «сегодня», завтрашний — уже нет", async ({ page, request }) => {
    const res = await request.post("/api/trpc/deals.create", { data: { json: { title: W4_DEAL } } })
    expect(res.ok(), await res.text()).toBe(true)
    const { id } = unwrap(await res.json()) as { id: string }

    try {
      await page.goto("/deals")
      const card = page.locator('[data-slot="card"]').filter({ hasText: W4_DEAL })
      await expect(card).toBeVisible({ timeout: 15_000 })

      await page.getByRole("button", { name: "Фильтры" }).click()
      const sheet = page.getByRole("dialog").filter({ hasText: "Создана с" })
      await expect(sheet.getByLabel("Создана с")).toBeVisible()

      await sheet.getByLabel("Создана с").fill(isoDay(new Date()))
      await expect(card).toBeVisible()

      const tomorrow = isoDay(new Date(Date.now() + 86_400_000))
      await sheet.getByLabel("Создана с").fill(tomorrow)
      await expect(card).toHaveCount(0)
      await expect(page.getByText("Нет сделок по выбранным фильтрам")).toBeVisible()

      await sheet.getByLabel("Создана с").fill("")
      await sheet.getByLabel("Создана по").fill(isoDay(new Date(Date.now() - 86_400_000)))
      await expect(card).toHaveCount(0)

      await sheet.getByRole("button", { name: "Сбросить" }).click()
      await expect(card).toBeVisible()
    } finally {
      await request.post("/api/trpc/deals.delete", { data: { json: { id } } })
    }
  })
})

/**
 * Регресс W5: график «Выручка по месяцам» обязан класть деньги в месяц того же
 * пояса, в котором экран печатает «Закрыта:», и не складывать разные валюты в
 * одну линию. Раньше ключ брался из UTC-среза метки, а value — из всех валют
 * сразу (71 200 ₽ там, где в базе 70 000 ₽ и 1 200 $).
 */
const W5_PREFIX = "E2E W5 выручка"

async function sweepW5(request: APIRequestContext) {
  const deals = await listAll<{ id: string; title: string }>(request, "deals.getAll")
  for (const deal of deals.filter((d) => d.title.startsWith(W5_PREFIX))) {
    await request.post("/api/trpc/deals.delete", { data: { json: { id: deal.id } } })
  }
}

test.describe("Выручка по месяцам (регресс W5)", () => {
  test.afterEach(async ({ request }) => {
    await sweepW5(request)
  })

  test("валюты — отдельными линиями, месяц — в поясе браузера", async ({ page, request }) => {
    await sweepW5(request)

    const close = async (currency: string, value: number) => {
      const created = await request.post("/api/trpc/deals.create", {
        data: { json: { title: `${W5_PREFIX} ${currency}`, value, currency } },
      })
      expect(created.ok(), await created.text()).toBe(true)
      const { id } = unwrap(await created.json()) as { id: string }
      const won = await request.post("/api/trpc/deals.updateStatus", {
        data: { json: { id, status: "WON" } },
      })
      expect(won.ok(), await won.text()).toBe(true)
      return unwrap(await won.json()) as { id: string; closedAt: string }
    }

    const rub = await close("RUB", 70000)
    await close("USD", 1200)

    const revenueUrls: string[] = []
    page.on("request", (req) => {
      if (req.url().includes("analytics.getRevenueByMonth")) revenueUrls.push(req.url())
    })

    await page.goto("/dashboard")
    const card = page.locator('[data-slot="card"]').filter({ hasText: "Выручка по месяцам" })
    await expect(card).toBeVisible()

    // Две валюты = две линии, и обе названы кодом валюты в легенде; прежняя
    // смешанная серия называлась «Выручка» и не различала рубли с долларами.
    const legend = card.getByRole("list", { name: "Валюты на графике" })
    await expect(legend.getByText("RUB").first()).toBeVisible({ timeout: 20_000 })
    await expect(legend.getByText("USD").first()).toBeVisible()
    expect(await card.locator(".recharts-line").count()).toBeGreaterThanOrEqual(2)
    await expect(legend.getByText("Выручка")).toHaveCount(0)
    await expect(card.getByText(/Не удалось загрузить/)).toHaveCount(0)

    // Месяц на оси — тот же, что напечатан на карточке этой сделки, и он
    // подписан по-русски, а не техническим ключом «ГГГГ-ММ».
    const zone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
    }).formatToParts(new Date(rub.closedAt))
    const key = `${parts.find((p) => p.type === "year")?.value}-${parts.find((p) => p.type === "month")?.value}`
    const svgText = (await card.locator("svg").first().textContent()) ?? ""
    expect(svgText).toContain(formatMonthLabel(key))
    expect(svgText).not.toContain(key)

    // Пояс действительно уехал на сервер: без него сервер не знает, чей месяц.
    const url = new URL(revenueUrls.at(-1) ?? "")
    const names = (url.pathname.split("/api/trpc/")[1] ?? "").replace(/\.batch$/, "").split(",")
    const slot = names.indexOf("analytics.getRevenueByMonth")
    expect(slot).toBeGreaterThanOrEqual(0)
    const input = JSON.parse(url.searchParams.get("input") ?? "{}")
    expect(input[String(slot)].json).toEqual({ timeZone: zone })
  })
})

/**
 * Регресс #179: заявки из verso были write-only — вебхук писал Lead, а ни один
 * экран его не читал, и README обещал «лид + активность», которых в UI нет.
 * /leads обязан показывать доставленную заявку (конверт формы из meta) и уметь
 * менять статус с экрана. Демо-лид кладёт seed-demo — в CI он есть в ci.db.
 */
const DEMO_LEAD = "Ирина Соколова"

test.describe("Заявки из verso на /leads (регресс #179)", () => {
  test("демо-лид виден, статус меняется с экрана и возвращается", async ({ page, request }) => {
    // Enrich only the browser's existing local fixture; the DB lead remains
    // untouched, and the status mutation below still hits the real test DB.
    await page.route("**/api/trpc/**", async (route) => {
      const names = new URL(route.request().url()).pathname.split("/api/trpc/")[1]?.split(",") ?? []
      const index = names.indexOf("leads.getAll")
      if (index < 0) return route.fallback()
      const response = await route.fetch()
      const body = await response.json()
      const data = unwrap(Array.isArray(body) ? body[index] : body) as {
        items: { name: string | null; meta: string | null }[]
      }
      const row = data.items.find((item) => item.name === DEMO_LEAD)
      if (row) {
        const meta = JSON.parse(row.meta ?? "{}")
        row.meta = JSON.stringify({
          ...meta,
          fields: {
            name: DEMO_LEAD,
            message: "Primary description",
            question: "Separate follow-up question",
            email: "Call me instead",
            ...Object.fromEntries(Array.from({ length: 14 }, (_, i) => [
              `custom_${i + 1}`, `answer_${i + 1}`,
            ])),
          },
        })
      }
      await route.fulfill({ response, json: body })
    })
    await page.goto("/leads")
    const card = page.locator('[data-slot="card"]').filter({ hasText: DEMO_LEAD }).first()
    await expect(card, "демо-лид из seed-demo не отрисован").toBeVisible()
    // Конверт формы verso (formName из meta) печатается под заголовком.
    await expect(card.getByText("Форма: Заявка на услугу")).toBeVisible()
    // Aliases may not have been mapped into the summary columns; all original
    // form fields (including the 13th and 14th custom values) must be accessible.
    const formFields = card.locator("details").filter({ hasText: "Все поля формы (18)" })
    const summary = formFields.locator("summary")
    await expect(summary).toBeVisible()
    await expect(formFields.getByText("Separate follow-up question")).not.toBeVisible()
    await summary.focus()
    await summary.press("Enter")
    await expect(formFields.getByText("Separate follow-up question")).toBeVisible()
    await expect(formFields.getByText("Call me instead")).toBeVisible()
    await expect(formFields.getByText("answer_13")).toBeVisible()
    await expect(formFields.getByText("answer_14")).toBeVisible()
    await summary.press("Enter")
    await expect(formFields.getByText("answer_14")).not.toBeVisible()
    await page.unroute("**/api/trpc/**")
    // Дата доставки: список заявок без «когда» непригоден для триажа, а поля
    // createdAt в Lead хватает — значит экран обязан его показывать.
    await expect(card.getByText(/\d{2} \S+ \d{4} \d{2}:\d{2}/)).toBeVisible()

    // Переключатель статуса — живой select: выбор обязан доезжать до сервера.
    // Внутри карточки, а не `.first()` по странице: список отсортирован по
    // createdAt desc, поэтому первым лежит не демо-лид, а самая свежая заявка
    // (a11y-анкер из seed-demo новее его) — проверялась бы чужая строка.
    const trigger = card.getByLabel(/^Статус заявки:/)
    await expect(trigger).toBeVisible()
    await trigger.click()
    await page.getByRole("option", { name: "Квалифицирована" }).click()
    await expect(page.getByText("Статус заявки: Квалифицирована")).toBeVisible()

    // Идемпотентность прогона: вернуть NEW, попутно доказав, что мутация легла в базу.
    const rows = await listAll<{
      id: string
      name: string | null
      status: string
    }>(request, "leads.getAll")
    const target = rows.find((r) => r.name === DEMO_LEAD)
    expect(target, "лид не найден через tRPC leads.getAll").toBeTruthy()
    expect(target!.status, "выбор с экрана не долетел до сервера").toBe("QUALIFIED")
    await request.post("/api/trpc/leads.setStatus", {
      data: { json: { id: target!.id, status: "NEW" } },
    })
  })
})

/**
 * Волна 2: конверсия заявки. Без неё «воронка от заявки до оплаты» из
 * docs/index.html существовала только на словах — Lead.contactId/dealId не
 * писались нигде.
 *
 * Круг самоочищающийся: удаления заявок в проекте нет (список delete зафиксирован
 * гейтом), поэтому демо-лид возвращается в «NEW без связей» командами
 * deals.delete + contacts.delete + leads.setStatus. Lead.contactId/dealId объявлены
 * ON DELETE SET NULL (20261130000000_add_lead), а better-sqlite3 держит
 * `PRAGMA foreign_keys = ON` — после удалений лид снова конвертируется, что и
 * проверяет второй reset в конце теста.
 */
type LeadRow = {
  id: string
  name: string | null
  status: string
  deal: { id: string } | null
  contact: { id: string } | null
}

async function demoLead(request: APIRequestContext): Promise<LeadRow | undefined> {
  const rows = await listAll<LeadRow>(request, "leads.getAll")
  return rows.find((r) => r.name === DEMO_LEAD)
}

async function resetDemoLead(request: APIRequestContext) {
  const lead = await demoLead(request)
  if (!lead) return
  if (lead.deal) {
    const res = await request.post("/api/trpc/deals.delete", { data: { json: { id: lead.deal.id } } })
    expect(res.ok(), `deals.delete: ${await res.text()}`).toBe(true)
  }
  if (lead.contact) {
    const res = await request.post("/api/trpc/contacts.delete", {
      data: { json: { id: lead.contact.id } },
    })
    expect(res.ok(), `contacts.delete: ${await res.text()}`).toBe(true)
  }
  if (lead.status !== "NEW") {
    await request.post("/api/trpc/leads.setStatus", { data: { json: { id: lead.id, status: "NEW" } } })
  }
}

test.describe("Конверсия заявки в контакт и сделку (волна 2)", () => {
  test("«В сделку» создаёт записи, даёт живые ссылки, повтор отказывает, круг закрывается", async ({
    page,
    request,
  }) => {
    await resetDemoLead(request)

    await page.goto("/leads")
    const card = page.locator('[data-slot="card"]').filter({ hasText: DEMO_LEAD }).first()
    await expect(card, "демо-лид не отрисован").toBeVisible()
    await expect(card.getByRole("link", { name: /^Сделка:/ })).toHaveCount(0)
    await expect(card.getByRole("link", { name: /^Контакт:/ })).toHaveCount(0)

    await card
      .getByRole("button", { name: `В сделку — заявку «${DEMO_LEAD}» в контакт и сделку` })
      .click()
    await expect(page.getByText("Заявка конвертирована: Ирина и сделка созданы")).toBeVisible()

    // Ссылки вместо мёртвого бейджа CONVERTED.
    const contactLink = card.getByRole("link", { name: "Контакт: Ирина Соколова" })
    const dealLink = card.getByRole("link", { name: "Сделка: Заявка: Ирина Соколова" })
    await expect(contactLink).toBeVisible()
    await expect(dealLink).toBeVisible()
    await expect(dealLink).toHaveAttribute("href", /^\/deals\/[^/]+$/)
    await expect(contactLink).toHaveAttribute("href", /^\/contacts\/[^/]+$/)
    // Кнопка не остаётся мёртвой: для CONVERTED её нет, статус виден в селекте.
    await expect(card.getByRole("button", { name: /^В сделку — заявку/ })).toHaveCount(0)
    await expect(card.getByLabel(/^Статус заявки:/)).toContainText("Конвертирована")

    // Ссылки ведут на существующие записи, а созданные видны в чужих списках —
    // ровно то, ради чего инвалидируются contacts/deals, а не только заявки.
    await dealLink.click()
    await expect(page).toHaveURL(/\/deals\/[^/]+$/)
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Заявка: Ирина Соколова")
    await page.goto("/contacts")
    await expect(
      page.locator('[data-slot="card"]').filter({ hasText: "Ирина Соколова" }).first()
    ).toBeVisible()

    // Идемпотентность на сервере: UI кнопку спрятал, но второй вызов обязан быть
    // CONFLICT, а не вторая сделка.
    const converted = await demoLead(request)
    const again = await request.post("/api/trpc/leads.convert", { data: { json: { id: converted!.id } } })
    expect(again.status(), await again.text()).toBe(409)
    const deals = await listAll<{ title: string }>(request, "deals.getAll")
    expect(deals.filter((d) => d.title === "Заявка: Ирина Соколова")).toHaveLength(1)

    // Закрытие круга: записи удалены, лид снова NEW и без связей — следующий
    // прогон конвертирует его так же, как этот.
    await resetDemoLead(request)
    const restored = await demoLead(request)
    expect(restored?.status).toBe("NEW")
    expect(restored?.deal, "deals.delete не отцепил сделку от заявки").toBeNull()
    expect(restored?.contact, "contacts.delete не отцепил контакт от заявки").toBeNull()
    const contacts = await listAll<{
      firstName: string
      lastName: string | null
    }>(request, "contacts.getAll")
    expect(contacts.filter((c) => c.firstName === "Ирина" && c.lastName === "Соколова")).toHaveLength(0)
  })
})

/**
 * Регресс #180 (переполнение сетки) и #169 (типографика заголовка записи).
 *
 * Замер 01.12.2026 на собранном артефакте; повторяется тестом ниже в этом файле:
 * неделимое название на /deals раскладывалось в карточке 315px по содержимому
 * 730px, правый край текста — 1011px при крае карточки 595px; на /projects —
 * 758px и 1039px. Заголовок физически лежал поверх соседней карточки.
 *
 * Юнит-гейт (tests/unit/record-card-title-source.test.tsx) держит контракт в
 * исходнике; сюда он не переносит только то, что меряется живым макетом:
 * min-content на `break-word` и на `anywhere` ведут себя по-разному именно при
 * расчёте сетки, а не в тексте класса.
 */
const P180 = "E2E180"
const P180_WORD = "Долгоеназваниебезпробелов"

async function createP180(request: APIRequestContext, proc: string, json: unknown) {
  const res = await request.post(`/api/trpc/${proc}`, { data: { json } })
  expect(res.ok(), `${proc}: ${await res.text()}`).toBe(true)
  return (unwrap(await res.json()) as { id: string }).id
}

async function sweepP180(request: APIRequestContext) {
  for (const [proc, field] of [
    ["tasks", "title"],
    ["projects", "name"],
    ["activities", "title"],
    ["deals", "title"],
    ["companies", "name"],
    ["contacts", "firstName"],
  ] as const) {
    const rows = await listAll<Record<string, string | null>>(request, `${proc}.getAll`)
    for (const row of rows.filter((r) => String(r[field] ?? "").startsWith(P180))) {
      await request.post(`/api/trpc/${proc}.delete`, { data: { json: { id: row.id } } })
    }
  }
}

test.describe("Неделимый заголовок в сетке карточек (регресс #180/#169)", () => {
  test.afterEach(async ({ request }) => {
    await sweepP180(request)
  })

  test("текст остаётся внутри своей карточки, соседняя не задета", async ({ page, request }) => {
    await sweepP180(request)

    const title = `${P180}-${P180_WORD.repeat(4)}`
    const dealId = await createP180(request, "deals.create", { title, value: 1000 })
    await createP180(request, "projects.create", { name: title, dealId })
    await createP180(request, "tasks.create", { title, dealId })
    await createP180(request, "activities.create", { title, content: "Проверка переполнения." })
    await createP180(request, "companies.create", { name: title })
    await createP180(request, "contacts.create", { firstName: title })

    const surfaces: [string, boolean][] = [
      ["/deals", true],
      ["/projects", true],
      ["/tasks", false],
      ["/activities", false],
      ["/companies", true],
      ["/contacts", true],
    ]

    for (const [route, isLink] of surfaces) {
      await page.goto(route)
      const card = page.locator('[data-slot="card"]').filter({ hasText: P180 }).first()
      await expect(card, `${route}: карточка с неделимым названием не найдена`).toBeVisible()

      const m = await card.evaluate((el, mark) => {
        const head = el.querySelector('[data-slot="card-title"]')
        const nodes = head ? Array.from(head.querySelectorAll("a,span")) : []
        // Зажатый узел — тот, что несёт line-clamp. После #168 тап-отступ живёт на
        // обёртке-ссылке, а зажатие и anywhere — на её потомке: мерить надо именно
        // его, иначе гейт молча снял бы замер с узла без clamp (wrap=normal).
        const clamped = nodes.find((n) => getComputedStyle(n).webkitLineClamp !== "none") ?? head
        const anchor = head?.querySelector("a")
        const tap = anchor ?? clamped?.closest('[data-slot="card-title"] > [title]') ?? null
        const cs = clamped ? getComputedStyle(clamped) : null
        const cardRect = el.getBoundingClientRect()
        const nodeRect = clamped?.getBoundingClientRect()
        const next = el.nextElementSibling
        const nextRect = next ? next.getBoundingClientRect() : null
        const sameRow = nextRect ? Math.abs(nextRect.top - cardRect.top) < 2 : false
        return {
          cardW: Math.round(cardRect.width),
          scrollOverflow: el.scrollWidth - el.clientWidth,
          textOverRight: nodeRect ? Math.round(nodeRect.right - cardRect.right) : null,
          overNextCard:
            nodeRect && sameRow && nextRect ? Math.round(nodeRect.right - nextRect.left) : null,
          clamp: cs?.webkitLineClamp ?? null,
          wrap: cs?.overflowWrap ?? null,
          font: cs?.fontFamily.split(",")[0].replace(/["']/g, "") ?? null,
          tag: clamped?.tagName ?? null,
          titleAttr: tap?.getAttribute("title") ?? null,
          linkHref: anchor instanceof HTMLAnchorElement ? anchor.getAttribute("href") : null,
          accessibleName: (tap?.textContent ?? "").trim().slice(0, mark.length),
        }
      }, P180)

      // Собственно #180: карточка не растягивается содержимым, и текст не выезжает
      // ни за свой край, ни за край соседней карточки в том же ряду.
      expect(m.scrollOverflow, `${route}: содержимое шире карточки на ${m.scrollOverflow}px`).toBeLessThanOrEqual(1)
      expect(m.textOverRight, `${route}: текст выступает за карточку на ${m.textOverRight}px`).toBeLessThanOrEqual(1)
      if (m.overNextCard !== null) {
        expect(m.overNextCard, `${route}: текст лёг на соседнюю карточку`).toBeLessThanOrEqual(0)
      }

      // #169: рабочая типографика вместо брендовой, перенос + clamp, полный
      // доступ к значению через title и через имя ссылки.
      expect(m.wrap, `${route}: overflow-wrap не участвует в min-content`).toBe("anywhere")
      expect(m.clamp, `${route}: заголовок не ограничен двумя строками`).toBe("2")
      expect(m.font, `${route}: заголовок рендерится брендовым ${m.font}`).not.toBe("Unbounded")
      expect(m.tag, `${route}: зажатый узел должен быть span`).toBe("SPAN")
      expect(m.titleAttr).toBe(title)
      expect(m.accessibleName).toBe(P180)
      if (isLink) expect(m.linkHref).toContain(route.slice(1))

      await expectNoPageOverflow(page)
    }
  })
})

/**
 * Регресс #169, вторая половина: различимость статуса и этапа на карточке
 * записи и mono для технических значений.
 *
 * Замер computed-стилей на собранном дереве (карточка сделки, 01.12.2026):
 * «Открыта» (статус) и «Новая» (этап) давали идентичные bg rgb(243,241,235) и
 * fg rgb(47,54,64) — два одинаковых серых пилля, из которых нельзя было понять,
 * где статус, где этап. Email на деталях рвался посреди домена, потому что
 * `[overflow-wrap:anywhere]` переносит всё подряд, а монотипного шрифта для
 * адресов не было: контракт V35 отдаёт IBM Plex Mono техническим значениям.
 *
 * Гейт меряет живой рендер, а не классы в исходнике: `bg-secondary` и
 * прозрачный фон outline-бейджа различаются вычисленным цветом, а «есть ли у
 * бейджа цветная метка» видно только в DOM карточки.
 */
const P169 = "E2E169"

async function createP169(request: APIRequestContext, proc: string, json: unknown) {
  const res = await request.post(`/api/trpc/${proc}`, { data: { json } })
  expect(res.ok(), `${proc}: ${await res.text()}`).toBe(true)
  return (unwrap(await res.json()) as { id: string }).id
}

async function sweepP169(request: APIRequestContext) {
  for (const [proc, field] of [
    ["deals", "title"],
    ["companies", "name"],
    ["contacts", "firstName"],
  ] as const) {
    const rows = await listAll<Record<string, string | null>>(request, `${proc}.getAll`)
    for (const row of rows.filter((r) => String(r[field] ?? "").startsWith(P169))) {
      await request.post(`/api/trpc/${proc}.delete`, { data: { json: { id: row.id } } })
    }
  }
}

test.describe("Статус против этапа и mono для адресов (регресс #169)", () => {
  test.afterEach(async ({ request }) => {
    await sweepP169(request)
  })

  test("два пилля на карточке различимы, адрес набран моноширинным", async ({ page, request }) => {
    await sweepP169(request)

    // deals.create без stageId сам берёт первый этап воронки — карточка обязана
    // показать и статус, и этап, иначе гейт мерил бы пустоту.
    const dealId = await createP169(request, "deals.create", {
      title: `${P169} Сделка с этапом`,
      value: 1000,
    })
    expect(dealId).toBeTruthy()
    const companyId = await createP169(request, "companies.create", {
      name: `${P169} Ромашка`,
      email: "e2e169@corvid.dev",
      website: "https://169.example-corvid.test/длинный-адрес-для-замера",
    })
    const contactId = await createP169(request, "contacts.create", {
      firstName: `${P169} Контакт`,
      email: "e2e169-contact@corvid.dev",
    })

    await page.goto("/deals")
    const card = page.locator('[data-slot="card"]').filter({ hasText: P169 }).first()
    await expect(card, "карточка сделки не найдена").toBeVisible()

    // Название этапа берётся из ответа сервера, а не из головы: deals.create
    // подставляет первый этап воронки, и в другой базе он может называться иначе.
    const dealRows = await listAll<{ id: string; stage?: { name: string } | null }>(
      request,
      "deals.getAll",
    )
    const dealRow = dealRows.find((r) => r.id === dealId)
    const stageName = dealRow?.stage?.name
    expect(stageName, "у созданной сделки нет этапа — гейт мерил бы один пилль").toBeTruthy()
    const statusLabel = dealStatusLabels.OPEN
    // Фикстура: если этап назовут тем же словом, что и статус, различать
    // пилли станет нечем — это просящий данных случай, а не регресс вёрстки.
    expect(stageName, "этап называется как статус — гейт не о чём мерить").not.toBe(statusLabel)

    const pills = await card.evaluate((el) =>
      [...el.querySelectorAll('[data-slot="badge"]')].map((b) => {
        const cs = getComputedStyle(b)
        const dot = b.querySelector('span[aria-hidden="true"]')
        return {
          text: (b.textContent ?? "").trim(),
          bg: cs.backgroundColor,
          border: cs.borderTopColor,
          dotBg: dot ? getComputedStyle(dot).backgroundColor : null,
        }
      }),
    )
    const status = pills.find((p) => p.text === statusLabel)
    const stage = pills.find((p) => p.text === stageName)
    expect(status, `нет пилля статуса «${statusLabel}» в ${JSON.stringify(pills)}`).toBeTruthy()
    expect(stage, `нет пилля этапа «${stageName}» в ${JSON.stringify(pills)}`).toBeTruthy()

    // Суть #169: два пилля не могут быть близнецами.
    expect(stage!.bg, "этап и статус залиты одним фоном").not.toBe(status!.bg)
    expect(stage!.border, "рамка этапа совпадает с рамкой статуса").not.toBe(status!.border)
    expect(stage!.dotBg, "у этапа нет цветной метки из stage.color").not.toBeNull()
    expect(status!.dotBg, "у статуса появилась метка — различимость снова потеряна").toBeNull()

    // Технические значения — IBM Plex Mono, и на деталях компании, и на деталях
    // контакта; email при этом целиком виден (перенос, а не обрезка).
    for (const [route, email] of [
      [`/companies/${companyId}`, "e2e169@corvid.dev"],
      [`/contacts/${contactId}`, "e2e169-contact@corvid.dev"],
    ] as const) {
      await page.goto(route)
      const mail = page.locator(`a[href="mailto:${email}"]`)
      await expect(mail, `${route}: письмо не находится`).toBeVisible()
      const mono = await mail.evaluate((el) => {
        const cs = getComputedStyle(el)
        return {
          font: cs.fontFamily.split(",")[0].replace(/["']/g, ""),
          clipped: el.scrollWidth - el.clientWidth,
        }
      })
      expect(mono.font, `${route}: адрес набран ${mono.font}, а неmono`).toBe("IBM Plex Mono")
      expect(mono.clipped, `${route}: адрес обрезан на ${mono.clipped}px`).toBeLessThanOrEqual(1)
    }

    await page.goto(`/companies/${companyId}`)
    const site = page.locator('a[href^="https://169.example-corvid.test"]')
    await expect(site, "сайт компании не отрендерен ссылкой").toBeVisible()
    expect(
      await site.evaluate((el) => getComputedStyle(el).fontFamily.split(",")[0].replace(/["']/g, "")),
      "URL набран не mono",
    ).toBe("IBM Plex Mono")

    await sweepP169(request)
  })
})

/**
 * Регресс #168: на 390px содержательная ссылка обязана быть кликабельной целиком,
 * а обрезанное значение — читаться полностью.
 *
 * Замер 01.12.2026 до правки на собранном дереве — обход 12 маршрутов при
 * 390×844 с hasTouch: 113 интерактивных элементов ниже 44px и 12 ниже 24px. А
 * 24px это уже пол WCAG 2.5.8 (AA), не «желательные 44» из HIG: заголовок
 * карточки 22px, URL 20px, «Перейти к задачам» 126×20, INV-0001 73×20, метка
 * сделки на доске 184×16. Плюс проба переполнения: на /tasks карточка 358px
 * с `<span>Сделка: …</span>` шириной 456px давала documentElement.scrollWidth
 * 497 при вьюпорте 390 — страница жила в горизонтальном скролле.
 *
 * После фикса (тот же обход и та же проба переполнения):
 * ниже 24px на 12 маршрутах — 0 элементов, обрезанных
 * без title — 0, горизонтального переполнения — 0. Ниже 44px остаются только
 * кнопки обвязки (`[data-slot="button"]`, 28–32px), которые AA проходят; они
 * исключены из замера сознательно и зафиксированы в SKILL.md, а не подогнаны
 * порогом: убери исключение — гейт покраснеет на «Доска» 93×32.
 *
 * `aside` проверяется перед замером не ради сайдбара: `hidden` в классе работает
 * только когда CSS применён, поэтому скрытый сайдбар — дешёвый признак
 * оформленного документа. Без этой проверки замер ловил негидрированный SSR и
 * выдавал 14 фантомных пунктов меню вместо реальных нарушений.
 *
 * Гейт доказан пятью мутациями, каждая — на реальном `next build`
 * (подсадки M9–M13; красные сообщения приведены ниже, сняты этим же гейтом):
 * убрать `max-md:py-3` у заголовка карточки → «/deals: ссылки ниже 44px:
 * [{"label":"E2E168 Краткая","h":22}…]»; убрать `max-md:whitespace-normal` у
 * адресной ссылки → «URL обрезан многоточием» (431px вместо ≤1); убрать
 * `title={text}` в заголовке → «/deals: обрезано без title»; вернуть
 * доремонтный `tasks/page.tsx` → «/tasks: горизонтальное переполнение 156px»;
 * перенести `max-md:py-3` с обёртки на сам зажатый бокс → «/deals: зажатый бокс
 * со своим отступом … [{"label":"E2E168 Краткая","padTop":12,"padBottom":12,
 * "h":46,"clamp":2,"lh":22}…]».
 * М13 закрывает тот класс, который первые четыре пропускали: отступ,
 * возвращённый на `-webkit-line-clamp`-бокс, даёт высоту 68px при clamp=2 —
 * тап-таргет формально ≥44px, но `line-clamp` режет по padding-edge, и третья
 * строка заголовка дорисовывалась поверх бейджа «Открыта» (скриншот /deals
 * до фикса, замер геометрии). Селектор высоты этого не видит, поэтому
 * проверяется сам инвариант: у зажатого бокса нет своего вертикального отступа,
 * а высота не больше clamp × line-height.
 * На восстановленном дереве тот же прогон зелёный (контрольные прогоны
 * после M13 и возврата правки — до подсадки и после неё).
 */
const P168 = "E2E168"
const P168_LONG_WORD = "НеделимоеОченьДлинноеНазваниеСделкиКотороеНеПомещаетсяВСтолбик"
const P168_URL = "https://168.example-corvid.test/очень-длинный-путь-который-не-влезает-в-карточку-целиком"

async function sweepP168(request: APIRequestContext) {
  // Порядок — от зависимых к независимым: счёт и задача смотрят на сделку.
  for (const [proc, field] of [
    ["invoices", "note"],
    ["tasks", "title"],
    ["projects", "name"],
    ["deals", "title"],
    ["companies", "name"],
  ] as const) {
    const rows = await listAll<Record<string, string | null>>(request, `${proc}.getAll`)
    for (const row of rows.filter((r) => String(r[field] ?? "").startsWith(P168))) {
      await request.post(`/api/trpc/${proc}.delete`, { data: { json: { id: row.id } } })
    }
  }
}

const measureMobileLayout = () => {
  const main = document.querySelector("main")
  if (!main) return { noMain: true as const }
  const named = (el: Element) =>
    (el.getAttribute("aria-label") ?? el.textContent ?? el.getAttribute("href") ?? "")
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 24)
  const titledSomewhere = (el: Element) => {
    for (let n: Element | null = el; n; n = n.parentElement) {
      if ((n.getAttribute("title") ?? "").trim()) return true
    }
    return false
  }
  const clipped: { label: string; over: number; titled: boolean }[] = []
  for (const el of Array.from(main.querySelectorAll<HTMLElement>("*"))) {
    const cs = getComputedStyle(el)
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) continue
    const ellipsis =
      cs.overflowX === "hidden" &&
      cs.textOverflow === "ellipsis" &&
      cs.whiteSpace === "nowrap"
    // line-clamp режет значение молча так же, как truncate, но белым пространством
    // не управляет — его эллипсис-ветка не ловит, поэтому проверяется и она.
    const clamp = cs.webkitLineClamp
    const truncated =
      (ellipsis && el.scrollWidth - r.width > 1) ||
      (!!clamp && clamp !== "none" && el.scrollHeight - el.clientHeight > 1)
    if (truncated) {
      clipped.push({ label: named(el), over: Math.round(el.scrollWidth - r.width), titled: titledSomewhere(el) })
    }
  }
  // line-clamp режет геометрию по padding-edge: собственный вертикальный отступ у
  // зажатого бокса открывает следующую строку ВНУТРИ его же высоты, и текст ложится
  // на соседа (замер 01.12.2026 на собранном дереве: clamp=2, h=68 при
  // padTop=padBottom=12px — третья строка заголовка влезала на бейдж «Открыта»,
  // снимок /deals). Range.getClientRects() при этом молчит: он отдаёт
  // расчётные прямоугольники строк независимо от клипа, поэтому «напечатано 4–5
  // строк» не сигнал. Значит инвариант механический: у зажатого бокса нет своего
  // py, а высота не больше clamp × line-height.
  const clampLeaks: {
    label: string
    padTop: number
    padBottom: number
    h: number
    clamp: number
    lh: number | null
  }[] = []
  for (const el of Array.from(main.querySelectorAll<HTMLElement>("*"))) {
    const cs = getComputedStyle(el)
    const clamp = Number.parseInt(cs.webkitLineClamp ?? "", 10)
    if (!Number.isFinite(clamp)) continue
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) continue
    const padTop = Math.round(parseFloat(cs.paddingTop) || 0)
    const padBottom = Math.round(parseFloat(cs.paddingBottom) || 0)
    const lh = Number.parseFloat(cs.lineHeight)
    if (padTop > 0 || padBottom > 0 || (Number.isFinite(lh) && r.height > clamp * lh + 2)) {
      clampLeaks.push({
        label: named(el),
        padTop,
        padBottom,
        h: Math.round(r.height),
        clamp,
        lh: Number.isFinite(lh) ? Math.round(lh) : null,
      })
    }
  }
  const smallLinks: { label: string; h: number }[] = []
  for (const a of Array.from(
    main.querySelectorAll<HTMLAnchorElement>('a[href]:not([data-slot="button"]):not([data-slot="badge"])'),
  )) {
    const r = a.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) continue
    if (r.height < 44) smallLinks.push({ label: named(a), h: Math.round(r.height) })
  }
  return {
    noMain: false as const,
    clipped,
    clampLeaks,
    smallLinks,
    // Карточки, которые гейт реально увидел: без этого числа замера PPR-страница
    // успевала открыться до данных, и проверка «все ссылки ≥44px» проходила бы по
    // пустому маршруту (тот же класс брака, что и D94 в verso).
    cards: main.querySelectorAll('[data-slot="card"]').length,
    links: main.querySelectorAll('a[href]:not([data-slot="button"]):not([data-slot="badge"])').length,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }
}

test.describe("Мобильные тап-таргеты и необрезанные адреса (регресс #168)", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test.afterEach(async ({ request }) => {
    await sweepP168(request)
  })

  test("ссылки не режутся на многоточие без title и не меньше 44px", async ({ page, request }) => {
    await sweepP168(request)

    const dealId = await createP169(request, "deals.create", {
      title: `${P168} ${P168_LONG_WORD}`,
      value: 1000,
    })
    // Короткое название — отдельный случай: оно встаёт в одну строку, и именно
    // такая ссылка в baseline была 124×22. Без подъёма на тач-высоте гейт обязан
    // краснеть на ней, а не только на двухстрочной.
    await createP169(request, "deals.create", { title: `${P168} Краткая`, value: 500 })
    const companyId = await createP169(request, "companies.create", {
      name: `${P168} Ромашка`,
      website: P168_URL,
    })
    await createP169(request, "tasks.create", { title: `${P168} Задача`, dealId })
    await createP169(request, "projects.create", { name: `${P168} Проект`, dealId })
    await createP169(request, "invoices.create", {
      dealId,
      companyId,
      note: P168,
      items: [{ name: `${P168} Работа`, qty: 1, price: 1000 }],
    })

    for (const route of [
      "/dashboard",
      "/deals",
      "/companies",
      "/tasks",
      "/tasks/board",
      "/projects",
      "/invoices",
      "/pipeline",
    ]) {
      await page.goto(route)
      await expect(page.locator("aside"), `${route}: CSS не применён — замер был бы фантомным`).toBeHidden()
      // Данные приходят потоком после статического скелета, поэтому ждём карточку,
      // а не загрузку маршрута: иначе проверка высоты снимала бы пустой main и
      // красной не стала бы никогда. Карточку, а не ссылку — на /tasks заголовок
      // записи это `<span>`, без href.
      await expect(
        page.locator('main [data-slot="card"]').first(),
        `${route}: main пуст — нечего мерить`,
      ).toBeVisible()
      const m = await page.evaluate(measureMobileLayout)
      expect(m.noMain, `${route}: на странице нет main`).toBe(false)
      if (m.noMain) return
      expect(m.cards, `${route}: измерено ${m.cards} карточек — гейт ничего не проверяет`).toBeGreaterThanOrEqual(1)
      expect(m.overflow, `${route}: горизонтальное переполнение ${m.overflow}px`).toBeLessThanOrEqual(1)
      expect(
        m.clipped.filter((c) => !c.titled),
        `${route}: обрезано без title: ${JSON.stringify(m.clipped.filter((c) => !c.titled))}`,
      ).toEqual([])
      expect(m.smallLinks, `${route}: ссылки ниже 44px: ${JSON.stringify(m.smallLinks)}`).toEqual([])
      expect(
        m.clampLeaks,
        `${route}: зажатый бокс со своим отступом или выше clamp × line-height: ${JSON.stringify(m.clampLeaks)}`,
      ).toEqual([])
    }

    // Прицельно по фикстуре: название в одну строку — ровно тот случай, который в
    // baseline был 124×22. Общий обход маршрутов мерит его только когда карточка
    // уже отрисована, поэтому здесь она ищется по имени напрямую.
    await page.goto("/deals")
    const shortTitle = page.getByRole("link", { name: `${P168} Краткая` })
    await expect(shortTitle, "карточка сделки с коротким названием не найдена").toBeVisible()
    expect(
      (await shortTitle.boundingBox())?.height ?? 0,
      "заголовок карточки в одну строку ниже 44px",
    ).toBeGreaterThanOrEqual(44)

    // Отдельно — сам адрес: он обязан весь целиком (перенос, а не «…»), и полное
    // значение должно лежать в title, потому что в карточке он всё равно узкий.
    await page.goto("/companies")
    const site = page.locator('a[href^="https://168.example-corvid.test"]').first()
    await expect(site, "сайт компании не отрендерен ссылкой").toBeVisible()
    const siteBox = await site.evaluate((el) => ({
      clipped: el.scrollWidth - el.clientWidth,
      h: Math.round(el.getBoundingClientRect().height),
      title: el.getAttribute("title"),
    }))
    expect(siteBox.clipped, "URL обрезан многоточием").toBeLessThanOrEqual(1)
    expect(siteBox.h, "URL-ссылка ниже 44px по высоте").toBeGreaterThanOrEqual(44)
    // title обязан начинаться с исходного значения поля: кириллический путь
    // safeExternalHref кодирует (%D0%BE…), и тогда ссылка честно дописывает
    // «откроется как …» — исходник не должен исчезать из доступного имени.
    expect(siteBox.title ?? "", "у обрезанного в сетке URL нет title с полным значением").toContain(
      P168_URL,
    )

    await sweepP168(request)
  })
})

/**
 * Волна 3 (#184): до этой спеки «маршрут покрыт e2e» означало «открылся без
 * ошибки». Детальные [id] не проверялись целиком, а ровно в них живёт содержимое
 * записи. Переход — кликом из списка: id приходит из приложения, а не выдуман
 * тестом, и проверка называет конкретное значение из базы.
 *
 * Круг самоочищающийся и в порядке зависимостей: счёт и проект ссылаются на
 * сделку, поэтому сначала invoice/project, потом сделка, контакт, компания.
 */
const W3 = "E2EW3"

async function createW3<T = Record<string, unknown>>(
  request: APIRequestContext,
  proc: string,
  json: unknown,
): Promise<T> {
  const res = await request.post(`/api/trpc/${proc}`, { data: { json } })
  expect(res.ok(), `${proc}: ${await res.text()}`).toBe(true)
  return unwrap(await res.json()) as T
}

async function sweepWave3(request: APIRequestContext) {
  const invoices = await listAll<{ id: string; note: string | null }>(request, "invoices.getAll")
  for (const inv of invoices.filter((i) => String(i.note ?? "").startsWith(W3))) {
    await request.post("/api/trpc/invoices.delete", { data: { json: { id: inv.id } } })
  }
  for (const [proc, field] of [
    ["projects", "name"],
    ["tasks", "title"],
    ["deals", "title"],
    ["contacts", "firstName"],
    ["companies", "name"],
  ] as const) {
    const rows = await listAll<Record<string, string | null>>(request, `${proc}.getAll`)
    for (const row of rows.filter((r) => String(r[field] ?? "").startsWith(W3))) {
      await request.post(`/api/trpc/${proc}.delete`, { data: { json: { id: row.id } } })
    }
  }
}

/** Локальная дата YYYY-MM-DD: dueDate хранится как date-only, UTC сдвинул бы день. */
function isoLocalMidMonth(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-15`
}

/**
 * Держит tRPC-запрос на лету, пока тест его не отпустит: состояние «данные ещё
 * не пришли» на локальном сервере иначе не поймать — ответ успевает раньше, чем
 * Playwright успевает посмотреть. continue() может бросить, если страница успела
 * отменить запрос, — это нормальный конец теста, а не падение.
 */
async function holdTrpcProc(page: Page, proc: string): Promise<() => void> {
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route("**/api/trpc/**", async (route) => {
    const path = new URL(route.request().url()).pathname
    const names = (path.split("/api/trpc/")[1] ?? "").split(",")
    if (!names.includes(proc)) {
      await route.fallback()
      return
    }
    await gate
    await route.continue().catch(() => {})
  })
  return () => release()
}

/** Заголовок месяца календаря: та же маска, что у CardTitle (LLLL, именительный). */
function calendarMonthLabel(offset: number): string {
  const d = new Date()
  d.setDate(1)
  d.setMonth(d.getMonth() + offset)
  return format(d, "LLLL yyyy", { locale: ru })
}

/**
 * Текст только видимого поддерева.
 *
 * После мягкой навигации Next 16 держит уходящую страницу в DOM: предок карточки
 * списка помечен `inert` и `display:none` (замер в браузере, волна 3), поэтому
 * `getByRole` её не видит, а `getByText` — видит: текстовый селектор не сверяется
 * с деревом доступности. Без этого «Закупщик» матчится и в подзаголовке карточки,
 * и в скрытой ещё карточке списка — strict mode violation вместо проверки.
 */
function shown(page: Page, text: string | RegExp) {
  return page.getByText(text).filter({ visible: true })
}

test.describe("Детальные маршруты показывают данные записи (волна 3)", () => {
  test.afterEach(async ({ request }) => {
    await sweepWave3(request)
  })

  test("цепочка компания→контакт→сделка→проект→счёт: карточка = значения из базы", async ({
    page,
    request,
  }) => {
    await sweepWave3(request)
    const company = await createW3<{ id: string }>(request, "companies.create", {
      name: `${W3} Ромашка`,
      email: "romashka@w3.corvid.test",
      address: "Казань, ул. Тукая, 12",
    })
    const contact = await createW3<{ id: string }>(request, "contacts.create", {
      firstName: `${W3}Анна`,
      lastName: "Тестова",
      companyId: company.id,
      position: "Закупщик",
    })
    const deal = await createW3<{ id: string }>(request, "deals.create", {
      title: `${W3} Поставка`,
      value: 250000,
      companyId: company.id,
      contactId: contact.id,
    })
    const project = await createW3<{ id: string }>(request, "projects.create", {
      name: `${W3} Внедрение`,
      dealId: deal.id,
      description: `${W3} описание этапа`,
    })
    // `note` — метка для свипа: список счетов больше не везёт позиции (W4),
    // поэтому маркер живёт на самом счёте, а не в его строках.
    const invoice = await createW3<{ id: string; number: string }>(request, "invoices.create", {
      companyId: company.id,
      dealId: deal.id,
      note: `${W3} оплата по этапам`,
      items: [{ name: `${W3} Работы`, qty: 2, price: 123450 }],
    })

    await page.goto("/companies")
    await page.locator('a[href^="/companies/"]').filter({ hasText: W3 }).first().click()
    await expect(page).toHaveURL(new RegExp(`/companies/${company.id}$`))
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`${W3} Ромашка`)
    await expect(page.getByRole("link", { name: "romashka@w3.corvid.test" })).toBeVisible()
    await expect(shown(page, "Казань, ул. Тукая, 12")).toBeVisible()
    await expect(shown(page, "Сделки компании (1)")).toBeVisible()
    await expect(shown(page, "У компании пока нет сделок")).toHaveCount(0)

    await page.goto("/contacts")
    await page.locator('a[href^="/contacts/"]').filter({ hasText: W3 }).first().click()
    await expect(page).toHaveURL(new RegExp(`/contacts/${contact.id}$`))
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`${W3}Анна Тестова`)
    await expect(shown(page, "Закупщик")).toBeVisible()
    await expect(shown(page, "У контакта пока нет сделок")).toHaveCount(0)
    await expect(page.locator(`a[href="/deals/${deal.id}"]`).filter({ visible: true })).toBeVisible()

    await page.goto("/deals")
    await page.locator('a[href^="/deals/"]').filter({ hasText: `${W3} Поставка` }).first().click()
    await expect(page).toHaveURL(new RegExp(`/deals/${deal.id}$`))
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`${W3} Поставка`)
    await expect(shown(page, formatMoney(250000, "RUB"))).toBeVisible()

    await page.goto("/projects")
    await page.locator('a[href^="/projects/"]').filter({ hasText: W3 }).first().click()
    await expect(page).toHaveURL(new RegExp(`/projects/${project.id}$`))
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`${W3} Внедрение`)
    await expect(shown(page, `${W3} описание этапа`)).toBeVisible()
    // The edit form supplies the version that it read when opening the sheet.
    await page.getByRole("button", { name: "Редактировать", exact: true }).click()
    await page.getByLabel("Описание", { exact: true }).fill(`${W3} обновлённое описание`)
    await page.getByRole("button", { name: "Сохранить", exact: true }).click()
    await expect(page.getByRole("button", { name: "Сохранить", exact: true })).toHaveCount(0)
    await expect(shown(page, `${W3} обновлённое описание`)).toBeVisible()

    await page.goto("/invoices")
    await page.locator('a[href^="/invoices/"]').filter({ hasText: invoice.number }).first().click()
    await expect(page).toHaveURL(new RegExp(`/invoices/${invoice.id}$`))
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Счёт ${invoice.number}`)
    await expect(shown(page, `${W3} Работы`)).toBeVisible()
    // Сумма единственной позиции (2 × 123 450) равна итогу, так что «такая сумма
    // где-то есть» ничего не доказывает — проверяем ячейку подвала таблицы.
    await expect(page.locator("table tfoot td").last()).toHaveText(formatMoney(246900, "RUB"))
    const scopes = await page
      .locator("table thead th")
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("scope")))
    expect(scopes.length, "таблица счёта потеряла заголовки колонок").toBe(5)
    expect(scopes, `scope у колонок: ${JSON.stringify(scopes)}`).toEqual([
      "col",
      "col",
      "col",
      "col",
      "col",
    ])
  })

  test("пока сделка не приехала — скелет карточки, а не строка «Загрузка...»", async ({
    page,
    request,
  }) => {
    await sweepWave3(request)
    const deal = await createW3<{ id: string }>(request, "deals.create", {
      title: `${W3} Ожидание`,
      value: 1000,
    })

    const release = await holdTrpcProc(page, "deals.getById")
    await page.goto("/deals")
    await page.locator('a[href^="/deals/"]').filter({ hasText: `${W3} Ожидание` }).first().click()
    await expect(page).toHaveURL(new RegExp(`/deals/${deal.id}$`))

    await expect(page.getByText("Загружается сделка")).toBeVisible()
    await expect(page.getByText("Загрузка сделки")).toHaveCount(0)
    const placeholders = page.locator('[data-slot="skeleton"]')
    expect(await placeholders.count()).toBeGreaterThanOrEqual(15)
    const hidden = await placeholders.evaluateAll((nodes) =>
      nodes.every((el) => el.getAttribute("aria-hidden") === "true"),
    )
    expect(hidden, "скелет озвучивается экранным читателем").toBe(true)
    expect(
      await page.getByRole("heading", { level: 1 }).count(),
      "скелет рисует заголовок заранее",
    ).toBe(0)

    release()
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`${W3} Ожидание`)
    await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0)
  })

  test("календарь: событие ведёт на сделку, стрелки и «Сегодня» листают месяцы", async ({
    page,
    request,
  }) => {
    await sweepWave3(request)
    const deal = await createW3<{ id: string }>(request, "deals.create", {
      title: `${W3} Календарь`,
      value: 5000,
    })
    const taskTitle = `${W3} Встреча`
    await createW3(request, "tasks.create", {
      title: taskTitle,
      // Use the 15th: the calendar intentionally renders adjacent-month days.
      dueDate: isoLocalMidMonth(),
      dealId: deal.id,
    })

    const monthTitle = page.locator('[data-slot="card-title"]').first()
    await page.goto("/calendar")
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Календарь")
    await expect(monthTitle).toHaveText(calendarMonthLabel(0))
    const event = page.getByRole("link", { name: taskTitle })
    await expect(event).toBeVisible()
    await expect(event).toHaveAttribute("href", `/deals/${deal.id}`)
    // Счётчик по каждому списку, а не один «в месяце»: число относится только к
    // выбранной странице, и объединённая цифра выдавала себя за месяц целиком.
    await expect(page.getByText(/Задачи за период: [1-9]\d*/)).toBeVisible()
    await expect(page.getByText(/Проекты за период: \d+/)).toBeVisible()

    await page.getByRole("button", { name: "Следующий месяц" }).click()
    await expect(monthTitle).toHaveText(calendarMonthLabel(1))
    await expect(event, "событие текущего месяца переехало в следующий").toHaveCount(0)

    await page.getByRole("button", { name: "Предыдущий месяц" }).click()
    await expect(monthTitle).toHaveText(calendarMonthLabel(0))
    await expect(event).toBeVisible()

    await page.getByRole("button", { name: "Следующий месяц" }).click()
    await page.getByRole("button", { name: "Следующий месяц" }).click()
    await expect(monthTitle).toHaveText(calendarMonthLabel(2))
    await page.getByRole("button", { name: "Сегодня" }).click()
    await expect(monthTitle).toHaveText(calendarMonthLabel(0))
    await expect(event).toBeVisible()

    await expectNoPageOverflow(page)
  })
})

/**
 * P1: журнал действий. Запись создаётся сервером в транзакции удаления, а
 * ADMIN видит её на экране /settings/audit. Компания заводится и удаляется
 * через API той же админской сессией — проверяется именно след мутации, а не
 * форма создания.
 */
test.describe("Аудит действий", () => {
  test("ADMIN видит удаление компании в журнале", async ({ page, request }) => {
    const name = `E2E Audit-компания ${Date.now()}`
    const created = await request.post("/api/trpc/companies.create", {
      data: { json: { name } },
    })
    expect(created.ok(), await created.text()).toBe(true)
    const { id } = unwrap(await created.json()) as { id: string }
    const removed = await request.post("/api/trpc/companies.delete", {
      data: { json: { id } },
    })
    expect(removed.ok(), await removed.text()).toBe(true)

    await page.goto("/settings")
    await page.getByRole("button", { name: "Журнал действий" }).click()
    await expect(page.getByRole("heading", { name: "Журнал действий" })).toBeVisible()

    // Параллельные спеки тоже пишут журнал: запись ищется по всем страницам,
    // а не предполагается первой строкой.
    const row = page.getByRole("row").filter({ hasText: name })
    for (let attempt = 0; attempt < 4 && (await row.count()) === 0; attempt++) {
      const next = page.getByRole("button", { name: "Вперёд" })
      if (!(await next.isVisible()) || (await next.isDisabled())) break
      await next.click()
      await expect(next).toBeEnabled()
    }
    await expect(row).toBeVisible()
    await expect(row).toContainText("Удалена компания")
  })
})
