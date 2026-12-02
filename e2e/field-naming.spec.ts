import { expect, test, type Page } from "@playwright/test"

/**
 * Гейт #165 в живом DOM: у каждого комбoboxа, который пользователь реально
 * видит, есть подпись — настоящая связь `<label for>` ↔ `id` либо `aria-label`
 * / `aria-labelledby`.
 *
 * Зачем он поверх статического сканера (tests/unit/field-naming-source.test.ts):
 * тот читает исходники и потому не замечает, что id в рантайме уехал на другой
 * элемент, что примитив перестал отдавать роль combobox, или что форма вообще
 * не отрисовалась. Здесь проверяется то, что отдал браузер.
 *
 * Почему «подпись», а не «имя»: у комбoboxа без подписи имя всё равно есть —
 * оно приходит из текста выбранного значения («Все статусы»), и экранному
 * читателю неоткуда узнать, что это за поле. Замер до правки
 * (.evidence/corvid-ui/naming-probe.json) показал ровно этот класс дефекта.
 *
 * Ожидание по конкретным id, а не «поспать»: список форм на этих страницах
 * приезжает с сервера, и первый же прогон прочитал 11 комбоксов вместо 19 —
 * он считал DOM в момент «Загрузка…». Поэтому состояние страницы принимается
 * только когда все задекларированные для него id появились (expect.poll), а
 * уже потом сканируется весь видимый combobox — включая тот, которого в списке
 * нет (его добавят завтра).
 *
 * Динамический id кастомного поля (`custom-<id>`) здесь не проверяется: в
 * baseline БД кастомных полей нет, а сеять их в read-only гейте значит тащить
 * mutate-контур в спеку. Он покрыт статическим сканером и живой пробой с
 * посевом и уборкой (.evidence/corvid-ui/naming-probe.mjs). Так же покрыты
 * contact-company и project-status: их страницы требуют записи, которой в
 * baseline нет.
 */

type State = { open?: string; ids: string[] }
type Surface = { path: string; states: State[] }

/** id берутся из исходников: `<SelectTrigger … id="…">` соответствующего файла. */
const SURFACES: Surface[] = [
  { path: "/dashboard", states: [{ ids: [] }] },
  { path: "/pipeline", states: [{ ids: [] }] },
  { path: "/calendar", states: [{ ids: [] }] },
  { path: "/tasks/board", states: [{ ids: [] }] },
  { path: "/settings", states: [{ ids: ["business-preset", "field-type"] }] },
  {
    path: "/deals",
    states: [
      { ids: [] },
      { open: "Фильтры", ids: ["deals-status-filter"] },
      // Диалог создания сделки полей-selectов не имеет — сканируется всё равно.
      { open: "Новая сделка", ids: [] },
    ],
  },
  {
    path: "/tasks",
    states: [
      { ids: [] },
      { open: "Фильтры", ids: ["tasks-status-filter", "tasks-priority-filter"] },
      // Приоритет в этой форме — не select (task-priority живёт в карточке
      // сделки и в проекте), поэтому id здесь нет, но скан всё равно обязателен.
      { open: "Добавить задачу", ids: [] },
    ],
  },
  {
    path: "/invoices",
    states: [
      {
        open: "Новый счёт",
        ids: ["invoice-company", "invoice-contact", "invoice-deal", "invoice-currency"],
      },
    ],
  },
  {
    path: "/projects",
    states: [
      { ids: [] },
      { open: "Фильтры", ids: ["projects-status-filter"] },
      { open: "Новый проект", ids: ["deal"] },
    ],
  },
  {
    path: "/contacts",
    states: [{ ids: [] }, { open: "Фильтры", ids: ["contacts-company-filter"] }],
  },
  { path: "/companies", states: [{ open: "Добавить компанию", ids: [] }] },
  { path: "/activities", states: [{ open: "Добавить активность", ids: ["type"] }] },
  // lead-status-0 виден только ADMIN/MANAGER (canWrite); e2e-профиль — ADMIN,
  // демо-лид кладёт seed-demo (один лид ⇒ ровно один переключатель статуса).
  { path: "/leads", states: [{ ids: ["lead-status-0"] }] },
]

/** Карточка сделки: оверлеи открываются по своим кнопкам, id — из deal-detail.tsx. */
const DEAL_CARD: State[] = [
  { ids: [] },
  { open: "Редактировать", ids: ["deal-currency", "deal-stage", "deal-company", "deal-contact"] },
  { open: "Добавить задачу", ids: ["task-priority"] },
  { open: "Добавить", ids: ["activity-type"] },
]

type Combo = { id: string; signed: boolean }

/** Видимые комбоксы живого DOM с фактом подписи. */
async function comboboxes(page: Page): Promise<Combo[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('[role="combobox"]'))
      .filter((el) => {
        const box = el.getBoundingClientRect()
        return box.width > 0 && box.height > 0
      })
      .map((el) => ({
        id: el.id || "(без id)",
        signed:
          // labels живёт на labelable-элементах (button у Base UI попадает под
          // них), но тип HTMLElement его не показывает.
          ((el as HTMLElement & { labels?: NodeListOf<HTMLLabelElement> }).labels?.length ?? 0) > 0 ||
          !!el.getAttribute("aria-label") ||
          !!el.getAttribute("aria-labelledby"),
      })),
  )
}

/**
 * Принять состояние: дождаться задекларированных id, затем потребовать, чтобы
 * каждый видимый комбокс был подписан. Возвращает увиденные id.
 */
async function checkState(page: Page, where: string, expected: string[]): Promise<string[]> {
  const wait = async () => {
    const found = await comboboxes(page)
    return expected.filter((id) => found.some((combo) => combo.id === id)).length
  }
  if (expected.length) {
    await expect
      .poll(wait, { timeout: 15_000, message: `${where}: поля формы не отрисовались` })
      .toBe(expected.length)
  }
  const found = await comboboxes(page)
  expect(
    found.filter((combo) => !combo.signed).map((combo) => `${where} → ${combo.id}`),
    where,
  ).toEqual([])
  return found.map((combo) => combo.id)
}

async function walkStates(page: Page, states: State[], seen: Set<string>) {
  for (const state of states) {
    const where = state.open ? `${page.url()} → «${state.open}»` : "страница"
    if (state.open) {
      const button = page.getByRole("button", { name: state.open, exact: true }).first()
      // Промолчать об отсутствующей кнопке — значит вычеркнуть её форму из
      // замера молча, и гейт станет зелёным без покрытия.
      await expect(button, `нет кнопки «${state.open}»`).toBeVisible()
      await button.click()
      const overlay = page.locator('[role="dialog"], [data-slot="sheet-content"]').first()
      await expect(overlay, `«${state.open}» не открылся`).toBeVisible()
    }
    for (const id of await checkState(page, where, state.ids)) seen.add(id)
    if (state.open) {
      await page.keyboard.press("Escape")
      await expect(
        page.locator('[role="dialog"], [data-slot="sheet-content"]'),
      ).toHaveCount(0)
    }
  }
}

const declaredOf = (states: State[]) => [...new Set(states.flatMap((state) => state.ids))]
const PAGE_IDS = declaredOf(SURFACES.flatMap((surface) => surface.states))
const CARD_IDS = declaredOf(DEAL_CARD)

test.describe("Каждый видимый select привязан к подписи (#165)", () => {
  test("таблица замера не пуста", () => {
    // Позитивный контроль самого гейта: пустой или урезанный список id делает
    // «нарушений нет» неотличимым от «мы ничего не искали».
    expect(new Set([...PAGE_IDS, ...CARD_IDS]).size).toBeGreaterThanOrEqual(18)
  })

  test("страницы и открытые ими формы", async ({ page }) => {
    const seen = new Set<string>()
    for (const surface of SURFACES) {
      await page.goto(surface.path)
      await expect(page.getByRole("link", { name: "Настройки" })).toBeVisible()
      await walkStates(page, surface.states, seen)
    }
    // Каждый задекларированный id обязан был появиться в живом DOM.
    expect(PAGE_IDS.filter((id) => !seen.has(id))).toEqual([])
  })

  test("карточка сделки", async ({ page }) => {
    await page.goto("/deals")
    const link = page.locator('a[href^="/deals/"]').first()
    await expect(link).toBeVisible()
    await link.click()
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
    const seen = new Set<string>()
    await walkStates(page, DEAL_CARD, seen)
    expect(CARD_IDS.filter((id) => !seen.has(id))).toEqual([])
  })
})
