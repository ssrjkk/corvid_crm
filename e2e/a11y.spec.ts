import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"

/**
 * Автоматический a11y-аудит axe-core (WCAG 2 A/AA).
 * Гейт: serious+critical нарушения = 0. Moderate/low не блокируют,
 * но выводятся в лог — их видно при отладке.
 */
async function seriousViolations(page: import("@playwright/test").Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze()
  for (const v of results.violations.filter(
    (x) => x.impact === "moderate" || x.impact === "minor"
  )) {
    console.log(`[a11y:${v.impact}] ${v.id}: ${v.nodes.length} узлов`)
  }
  return results.violations.filter((v) => v.impact === "critical" || v.impact === "serious")
}

test.describe("a11y: гостевые страницы", () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test("лендинг без serious/critical нарушений", async ({ page }) => {
    await page.goto("/")
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Corvid")
    expect(await seriousViolations(page)).toEqual([])
  })

  test("вход без serious/critical нарушений", async ({ page }) => {
    await page.goto("/sign-in")
    await expect(page.getByPlaceholder("Email")).toBeVisible()
    expect(await seriousViolations(page)).toEqual([])
  })
})

test.describe("a11y: авторизованная зона", () => {
  test("дашборд без serious/critical нарушений", async ({ page }) => {
    await page.goto("/dashboard")
    await expect(page.getByRole("heading", { name: "Дашборд" })).toBeVisible()
    await settled(page)
    expect(await seriousViolations(page)).toEqual([])
  })

  // #186: страница 404 переехала из гостевой зоны в авторизованную — гость на
  // неизвестном адресе получает вход, поэтому сканировать здесь нужно тот
  // рендер, который пользователь действительно видит.
  test("404 без serious/critical нарушений", async ({ page }) => {
    await page.goto("/no-such-page")
    await expect(page.getByText("Страница не найдена")).toBeVisible()
    expect(await seriousViolations(page)).toEqual([])
  })

  test("счета без serious/critical нарушений", async ({ page }) => {
    await page.goto("/invoices")
    await expect(page.getByRole("heading", { name: "Счета" })).toBeVisible()
    await settled(page)
    expect(await seriousViolations(page)).toEqual([])
  })

  test("доска задач без serious/critical нарушений", async ({ page }) => {
    await page.goto("/tasks/board")
    await expect(page.getByRole("heading", { name: "Доска задач" })).toBeVisible()
    await settled(page)
    expect(await seriousViolations(page)).toEqual([])
  })

  test("воронка без serious/critical нарушений", async ({ page }) => {
    await page.goto("/pipeline")
    await expect(page.getByRole("heading", { name: "Воронка сделок" })).toBeVisible()
    await settled(page)
    expect(await seriousViolations(page)).toEqual([])
  })

  test("заявки без serious/critical нарушений", async ({ page }) => {
    await page.goto("/leads")
    await expect(page.getByRole("heading", { name: "Заявки" })).toBeVisible()
    await settled(page)
    // Позитивный контроль покрытия: кнопка «В сделку» рендерится только у
    // NEW/QUALIFIED. Без неё «нарушений нет» неотличимо от «нарушать было нечему»
    // — ровно так дефект доступного имени и пережил несколько зелёных прогонов.
    // Ищем по видимому тексту, а не по имени: контроль обязан отвечать на вопрос
    // «кнопка на экране есть?», а не «как она подписана» — иначе мутация подписи
    // падает здесь и axe до нарушения просто не доходит (замерено на M30).
    await expect(
      page
        .locator('[data-slot="card"]')
        .filter({ hasText: SEED.lead })
        .first()
        .locator('[data-slot="button"]')
        .filter({ hasText: "В сделку" }),
      `на /leads нет конвертируемой заявки «${SEED.lead}» — анкер не накатан?`
    ).toBeVisible()
    expect(await seriousViolations(page)).toEqual([])
  })

  test("настройки без serious/critical нарушений", async ({ page }) => {
    await page.goto("/settings")
    await expect(page.getByRole("heading", { name: "Настройки" })).toBeVisible()
    // Карточка пресетов (V36) — заодно проверяет подпись Select и контраст.
    await expect(page.getByText("Шаблон бизнеса")).toBeVisible()
    await settled(page)
    expect(await seriousViolations(page)).toEqual([])
  })

  test("журнал действий без serious/critical нарушений", async ({ page }) => {
    await page.goto("/settings/audit")
    await expect(page.getByRole("heading", { name: "Журнал действий" })).toBeVisible()
    await settled(page)
    expect(await seriousViolations(page)).toEqual([])
  })

  // P4: остальные списки CRM. Раньше axe мерил только счета, доску, воронку,
  // заявки и настройки — плотные таблицы и карточки сделок/компаний/контактов/
  // проектов/задач/активностей не измерялись вовсе.
  test("сделки без serious/critical нарушений", async ({ page }) => {
    await page.goto("/deals")
    await expect(page.getByRole("heading", { name: "Сделки" })).toBeVisible()
    await settled(page)
    expect(await seriousViolations(page)).toEqual([])
  })

  test("компании без serious/critical нарушений", async ({ page }) => {
    await page.goto("/companies")
    await expect(page.getByRole("heading", { name: "Компании" })).toBeVisible()
    await settled(page)
    expect(await seriousViolations(page)).toEqual([])
  })

  test("контакты без serious/critical нарушений", async ({ page }) => {
    await page.goto("/contacts")
    await expect(page.getByRole("heading", { name: "Контакты" })).toBeVisible()
    await settled(page)
    expect(await seriousViolations(page)).toEqual([])
  })

  test("проекты без serious/critical нарушений", async ({ page }) => {
    await page.goto("/projects")
    await expect(page.getByRole("heading", { name: "Проекты" })).toBeVisible()
    await settled(page)
    expect(await seriousViolations(page)).toEqual([])
  })

  test("задачи без serious/critical нарушений", async ({ page }) => {
    await page.goto("/tasks")
    await expect(page.getByRole("heading", { name: "Задачи" })).toBeVisible()
    await settled(page)
    expect(await seriousViolations(page)).toEqual([])
  })

  test("активности без serious/critical нарушений", async ({ page }) => {
    await page.goto("/activities")
    await expect(page.getByRole("heading", { name: "Активности" })).toBeVisible()
    await settled(page)
    expect(await seriousViolations(page)).toEqual([])
  })
})

/**
 * Волна 3: детальные страницы и календарь.
 *
 * До этого аудит мерил шесть списков и три гостевые страницы, а карточка записи —
 * экран, где на самом деле живут суммы, даты и таблица позиций, — не измерялась
 * ничем. Записи берутся из списка, а не выдумываются: на `/deals/нет-такого` axe
 * измерил бы 404, что выглядело бы как зелёный прогон. Берётся не первая
 * карточка, а карточка с надписью эталонной записи — см. seededDetailId.
 *
 * Переход оставлен литералом с косой чертой намеренно: число a11y-страниц в
 * PROMPT.md считает гейт, который вытаскивает цель из строкового литерала первого
 * аргумента `page.goto` (tests/unit/docs-counters.test.ts). Переменная вместо
 * литерала — это тихое расхождение доков и замера.
 */
/** Эталонные записи, которые накатывает scripts/seed-demo.mjs. */
const SEED = {
  company: "Кофейня «Ромашка»",
  contact: "Вера Холодова",
  deal: "Демо-сайт для «Ромашка»",
  project: "Запуск сайта «Ромашка»",
  invoice: "INV-0001",
  // Заявка-анкер вставляется по имени, а не по пустой таблице: она единственная
  // гарантирует, что на /leads есть NEW-заявка, то есть кнопка «В сделку».
  lead: "Пётр Галкин",
} as const

/**
 * Axe обязан измерять экран с данными, а не кадр до гидрации. Списки тянутся
 * tRPC-запросом уже после монтирования, и `loading.tsx` тут ничем не помогает:
 * сегменты клиентские, сервер ничего не ждёт. Без ожидания скан спокойно
 * проходил по скелету — так на /leads не увидели WCAG 2.5.3 на кнопке
 * «В сделку»: обычный прогон зелёный, `--repeat-each=2` красный (строки успели
 * отрисоваться). Мёртвого «Загрузка…» в steady-state на измеряемых экранах нет
 * (grep по src/app), поэтому исчезновение этих подписей и есть признак данных.
 */
async function settled(page: Page) {
  await expect(page.getByText(/[Зз]агруз/), "экран остался в состоянии загрузки").toHaveCount(0)
}

/**
 * id детальной страницы по надписи карточки эталонной записи.
 *
 * Первая карточка списка для этого не годится, и это был реальный флейк, а не
 * предположение: `getAll` сортирует по `createdAt desc`, поэтому верх списка —
 * самая свежая строка, а параллельные проекты той же базы (crm, fields,
 * destructive, viewer) создают такие строки и удаляют их в `afterEach`
 * (sweepP168/P169/P180/sweepWave3). a11y-спек читает, но ничего не пишет, и
 * успевал взять id чужого тестового объекта, а к `page.goto` запись уже не
 * было: деталь рендерит ветку «не найден» (invoice-detail.tsx:48-55), где h1
 * нет вовсе, и тест падал как «element(s) not found» — с зелёным retry, потому
 * что к повтору свип уже отработал. Якорь по надписи даёт запись, которую ни
 * один свип не удаляет (все фильтрованы по префиксам P168/P169/P180/W3), и
 * заодно доказывает, что открылась именно она, а не «какая-то» страница.
 */
async function seededDetailId(
  page: Page,
  listPath: string,
  prefix: string,
  label: string,
): Promise<string> {
  await page.goto(listPath)
  const card = page.locator(`a[href^="${prefix}"]`).filter({ hasText: label }).first()
  await expect(card, `${listPath}: карточки «${label}» нет — семя не накатано?`).toBeVisible()
  const href = await card.getAttribute("href")
  return href!.slice(prefix.length)
}

test.describe("a11y: карточки записей", () => {
  test("календарь без serious/critical нарушений", async ({ page }) => {
    await page.goto("/calendar")
    await expect(page.getByRole("heading", { name: "Календарь" })).toBeVisible()
    await settled(page)
    // Сетка обязана быть обозначенной регионом с подсказкой про горизонтальный скролл.
    await expect(page.getByRole("region", { name: "Календарь" })).toBeVisible()
    expect(await seriousViolations(page)).toEqual([])
  })

  test("карточка сделки без serious/critical нарушений", async ({ page }) => {
    const id = await seededDetailId(page, "/deals", "/deals/", SEED.deal)
    await page.goto("/deals/" + id)
    await expect(page.getByRole("heading", { level: 1 })).toContainText(SEED.deal)
    expect(await seriousViolations(page)).toEqual([])
  })

  test("карточка контакта без serious/critical нарушений", async ({ page }) => {
    const id = await seededDetailId(page, "/contacts", "/contacts/", SEED.contact)
    await page.goto("/contacts/" + id)
    await expect(page.getByRole("heading", { level: 1 })).toContainText(SEED.contact)
    expect(await seriousViolations(page)).toEqual([])
  })

  test("карточка компании без serious/critical нарушений", async ({ page }) => {
    const id = await seededDetailId(page, "/companies", "/companies/", SEED.company)
    await page.goto("/companies/" + id)
    await expect(page.getByRole("heading", { level: 1 })).toContainText(SEED.company)
    expect(await seriousViolations(page)).toEqual([])
  })

  test("карточка проекта без serious/critical нарушений", async ({ page }) => {
    const id = await seededDetailId(page, "/projects", "/projects/", SEED.project)
    await page.goto("/projects/" + id)
    await expect(page.getByRole("heading", { level: 1 })).toContainText(SEED.project)
    expect(await seriousViolations(page)).toEqual([])
  })

  test("счёт без serious/critical нарушений: таблица позиций подписана", async ({ page }) => {
    const id = await seededDetailId(page, "/invoices", "/invoices/", SEED.invoice)
    await page.goto("/invoices/" + id)
    await expect(page.getByRole("heading", { level: 1 })).toContainText(`Счёт ${SEED.invoice}`)
    // axe не ругается на <th> без scope, поэтому связь «колонка ↔ заголовок»
    // проверяется здесь отдельно: без scope таблица для чтения с экрана — поток чисел.
    const scopes = await page
      .locator("table thead th")
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("scope")))
    expect(scopes.length, "на счёте нет таблицы позиций").toBeGreaterThan(0)
    expect(scopes, `scope у колонок: ${JSON.stringify(scopes)}`).toEqual(
      scopes.map(() => "col"),
    )
    expect(await seriousViolations(page)).toEqual([])
  })
})
