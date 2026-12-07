import { expect, test, type Locator, type Page } from "@playwright/test"
import {
  acceptConfirm,
  alertDialog,
  cancelByButton,
  cancelByEscape,
  deleteViaConfirm,
  openConfirm,
} from "./confirm-delete"

/**
 * Гейт «ни одно разрушительное действие не срабатывает с одного клика».
 *
 * Живой замер до правки (проба deleteUI на собранном дереве, 29.11.2026):
 * созданная пробою сделка исчезала после одного клика по «Удалить» —
 * dialogAppeared=false, stillThere=false. Теперь клик обязан только открыть
 * AlertDialog; исчезнуть запись может после явного подтверждения.
 *
 * Проверяются восемь реальных мест удаления (сделка, счёт, кастомное поле,
 * компания, контакт, проект, активность, задача) и полный круг в первом из них:
 * отмена кнопкой, отмена Escape, возврат фокуса на триггер, удаление только по
 * подтверждению. Компания проверяется полным кругом create → edit → delete,
 * потому что волна 1 закрыла и правку (единый редактор на detail-странице).
 *
 * Исключение осознанное и проверенное этим же файлом: удаление ПУСТОГО этапа
 * воронки остаётся в один клик — непустой этап сервер отклоняет
 * (pipeline.deleteStage → CONFLICT «сначала перенесите их»), а кнопка
 * недоступна ровно на тех этапах, где есть сделки. Тест это измеряет, а не
 * декларирует.
 *
 * Два правила, без которых спека врет:
 * 1) survivor — только DOM-локатор (getByText/getByLabel/[data-slot]): при
 *    открытом диалоге фон скрыт от дерева доступности, и getByRole вернул бы 0
 *    (замер на собранном дереве: при открытом диалоге role-ссылки 3→0,
 *    css-якоря остаются 3);
 * 2) списки читаются после загрузки и только относительными счётчиками:
 *    .first() на «Загрузка…» даёт прошлую запись (замер красного прогона:
 *    вместо созданного INV-0002 прочитали демо-INV-0001), а несколько карточек
 *    с одним заголовком от ретраев ломают strict mode (замер: resolved to 3).
 *
 * Самоочистка: try/finally. Остатки от прерванных прогонов (созданных ДО этого
 * запуска) вычищаются отдельно — e2e-сьют не угадывает чужие записи:
 * `sweepInvoices()` и `sweepCards()` в этом же файле.
 */

const DEAL_TITLE = "E2E Confirm-сделка"
const FIELD_LABEL = "E2E Confirm поле"
const ITEM_NAME = "E2E Confirm позиция"
const COMPANY = "E2E Confirm-компания"
const COMPANY_EDITED = "E2E Confirm-компания правка"
const CONTACT = "E2E Confirm Контакт"
const PROJECT = "E2E Confirm-проект"
const ACTIVITY = "E2E Confirm-активность"
const TASK = "E2E Confirm-задача"
/** Не содержит TASK: иначе «старая подпись исчезла» было бы ложью. */
const TASK_EDITED = "E2E Confirm-правка"
/** Общий префикс всех записей спеки — по нему идёт самоочистка. */
const SWEEP = "E2E Confirm"

/** Пустые состояния списков — маркеры того, что список реально загружен. */
const EMPTY = {
  companies: /Компаний пока нет|Нет компаний по выбранным фильтрам/,
  contacts: /Контактов пока нет|Нет контактов по выбранным фильтрам/,
  projects: /Проектов пока нет|Нет проектов по выбранным фильтрам/,
  activities: /Активностей пока нет/,
  tasks: /Задач пока нет|Нет задач по выбранным фильтрам/,
} as const

function cardOf(page: Page, text: string) {
  return page.locator('[data-slot="card"]').filter({ hasText: text })
}

/**
 * Список загружен: либо пустое состояние, либо хотя бы одна карточка. Без этого
 * якоря toHaveCount(0) проходит на «Загрузка…» — гейт выглядел бы зелёным,
 * ничего не увидев (тот же класс дефекта, что в e2e/viewer.spec.ts).
 */
async function settledList(page: Page, emptyText: RegExp) {
  await expect(
    page.getByText(emptyText).or(page.locator('[data-slot="card"]').first()),
  ).toBeVisible({ timeout: 15_000 })
}

/**
 * Вычистить остатки прогонов, прерванных до finally. Префикс в регулярке ловит и
 * переименованную запись, иначе правка оставляла бы сироту между запусками.
 */
async function sweepCards(
  page: Page,
  path: string,
  text: string,
  triggerName: RegExp,
  heading: RegExp,
  emptyText: RegExp,
) {
  await page.goto(path)
  await settledList(page, emptyText)
  const cards = cardOf(page, text)
  while (await cards.count()) {
    const before = await cards.count()
    await openConfirm(
      page,
      cards.first().getByRole("button", { name: triggerName }),
      heading,
      cards.first(),
    )
    await alertDialog(page).getByRole("button", { name: "Удалить", exact: true }).click()
    await expect(alertDialog(page)).toHaveCount(0)
    await expect(cards).toHaveCount(before - 1)
  }
}

/** Открыть диалог, проверить его текст и удалить запись подтверждением. */
async function confirmCircle(
  page: Page,
  cards: Locator,
  triggerName: string,
  heading: RegExp,
  details: string[],
) {
  const row = cards.first()
  const trigger = row.getByRole("button", { name: triggerName })
  await openConfirm(page, trigger, heading, row)
  for (const detail of details) {
    await expect(alertDialog(page)).toContainText(detail)
  }
  await cancelByButton(page, row)
  await openConfirm(page, trigger, heading, row)
  await acceptConfirm(page, cards)
}

function dealCard(page: Page) {
  return page.locator('[data-slot="card"]').filter({ hasText: DEAL_TITLE })
}

/**
 * Вычистить ВСЕ сделки этого заголовка: ретраи и прерванные прогоны оставляют
 * несколько карточек, а локатор без .first() на них падает strict-mode-ошибкой.
 */
async function deleteConfirmDeals(page: Page) {
  await page.goto("/deals")
  const cards = dealCard(page)
  // Маркер ЗАГРУЖЕННОГО списка: пустое состояние либо любая карточка сделки.
  await expect(
    page
      .getByText("Нет сделок по выбранным фильтрам")
      .or(page.locator('[data-slot="card"]').first()),
  ).toBeVisible({ timeout: 15_000 })
  while (await cards.count()) {
    const before = await cards.count()
    await openConfirm(
      page,
      cards.first().getByRole("button", { name: `Удалить сделку ${DEAL_TITLE}` }),
      /Удалить сделку\?/,
      cards.first(),
    )
    await alertDialog(page).getByRole("button", { name: "Удалить", exact: true }).click()
    await expect(alertDialog(page)).toHaveCount(0)
    await expect(cards).toHaveCount(before - 1)
  }
}

async function createDeal(page: Page) {
  await deleteConfirmDeals(page)
  await page.getByRole("button", { name: "Новая сделка" }).click()
  await page.locator("#title").fill(DEAL_TITLE)
  await page.getByRole("button", { name: "Создать", exact: true }).click()
  await expect(page.getByText("Сделка создана")).toBeVisible()
  await expect(dealCard(page)).toHaveCount(1)
}

async function readInvoiceNumbers(page: Page) {
  const texts = await page.getByRole("link", { name: /^INV-\d+$/ }).allTextContents()
  return texts.map((text) => text.trim())
}

/** Номера счетов из ЗАГРУЖЕННОГО списка (роль — вне диалога, это безопасно). */
async function invoiceNumbers(page: Page) {
  await expect(page.getByText("Загрузка счетов…")).toBeHidden()
  return readInvoiceNumbers(page)
}

async function createInvoice(page: Page) {
  await page.goto("/invoices")
  const before = (await invoiceNumbers(page)).length
  await page.getByRole("button", { name: "Новый счёт" }).click()
  await page.getByPlaceholder("Наименование работ").fill(ITEM_NAME)
  await page.getByRole("button", { name: "Создать счёт" }).click()
  await expect(page.getByText("Счёт создан")).toBeVisible()
  // Список пересобирается после мутации: без ожидания «ровно +1» .first()
  // читает прошлую строку, и гейт удаляет не свою запись.
  await expect
    .poll(async () => (await readInvoiceNumbers(page)).length, { timeout: 15_000 })
    .toBe(before + 1)
  const [number] = await readInvoiceNumbers(page)
  if (!number) throw new Error("Счёт создан, но его номер не найден в списке")
  return number
}

/** Удалить всё, чего не было в baseline — ровно то, что создал этот прогон. */
async function sweepInvoices(page: Page, baseline: string[]) {
  await page.goto("/invoices")
  for (const number of await invoiceNumbers(page)) {
    if (baseline.includes(number)) continue
    await deleteViaConfirm(
      page,
      page.getByLabel(`Удалить ${number}`),
      /Удалить черновик счёта\?/,
      page.getByText(number, { exact: true }),
    )
  }
}

async function createField(page: Page) {
  await page.goto("/settings")
  await deleteConfirmFields(page)
  await page.locator("#field-name").fill(FIELD_LABEL)
  await page.getByRole("button", { name: "Добавить поле" }).click()
  await expect(page.getByText("Поле добавлено")).toBeVisible()
}

function fieldsCard(page: Page) {
  return page.locator('[data-slot="card"]').filter({ hasText: "Поля (Сделки)" })
}

async function deleteConfirmFields(page: Page) {
  const card = fieldsCard(page)
  await expect(card).toBeVisible()
  await expect(card.getByText("Загрузка…")).toBeHidden()
  const trigger = card.getByRole("button", { name: `Удалить поле «${FIELD_LABEL}»` })
  while (await trigger.count()) {
    await deleteViaConfirm(
      page,
      trigger.first(),
      /Удалить поле\?/,
      card.getByText(FIELD_LABEL, { exact: true }),
    )
  }
}

/** Записать счётчик сделок рядом с каждой кнопкой удаления этапа. */
async function stageDeleteState(card: Locator) {
  return card.getByRole("button", { name: /^Удалить / }).evaluateAll((els) =>
    els.map((el) => {
      // Поднимаемся до строки, где живёт подпись «Сделок на этапе: N».
      let node: Element | null = el
      while (node && !/Сделок на этапе:\s*\d+/.test(node.textContent ?? "")) {
        node = node.parentElement
      }
      const match = node?.textContent?.match(/Сделок на этапе:\s*(\d+)/)
      return {
        stage: el.getAttribute("aria-label") ?? "",
        deals: match ? Number(match[1]) : -1,
        disabled: el.hasAttribute("disabled"),
      }
    }),
  )
}

test.describe("Разрушительные действия требуют подтверждения", () => {
  test("сделка: клик открывает диалог, отмена сохраняет, подтверждение удаляет", async ({
    page,
  }) => {
    await createDeal(page)
    const card = dealCard(page).first()
    const trigger = card.getByRole("button", { name: `Удалить сделку ${DEAL_TITLE}` })
    try {
      await openConfirm(page, trigger, /Удалить сделку\?/, card)
      await expect(alertDialog(page)).toContainText(DEAL_TITLE)
      // Описаны настоящие последствия каскада, а не абстрактное «вы уверены?».
      await expect(alertDialog(page)).toContainText("Задачи, активности и счета")
      await cancelByButton(page, card)

      await trigger.click()
      await expect(alertDialog(page).getByRole("button", { name: "Отмена" })).toBeFocused()
      await cancelByEscape(page, card)
      // Escape возвращает фокус туда, откуда пользователь пришёл.
      await expect(trigger).toBeFocused()

      await openConfirm(page, trigger, /Удалить сделку\?/, card)
      await acceptConfirm(page, card)
    } finally {
      await deleteConfirmDeals(page)
    }
  })

  test("счёт: удаление только через диалог, позиции честно обещаны в тексте", async ({
    page,
  }) => {
    await page.goto("/invoices")
    const baseline = await invoiceNumbers(page)
    const number = await createInvoice(page)
    // DOM-локатор, не getByRole: под открытым диалогом фон скрыт от дерева
    // доступности и role-запрос вернул бы 0 — гейт выглядел бы как «удаление с
    // одного клика».
    const row = () => page.getByText(number, { exact: true })
    const trigger = page.getByLabel(`Удалить ${number}`)
    try {
      await openConfirm(page, trigger, /Удалить черновик счёта\?/, row())
      await expect(alertDialog(page)).toContainText(number)
      await expect(alertDialog(page)).toContainText("Позиции счёта будут удалены")
      await cancelByButton(page, row())

      await openConfirm(page, trigger, /Удалить черновик счёта\?/, row())
      await acceptConfirm(page, row())
    } finally {
      await sweepInvoices(page, baseline)
    }
  })

  test("кастомное поле: диалог называет поле и тип сущности, значения обещаны", async ({
    page,
  }) => {
    await createField(page)
    const card = fieldsCard(page)
    const label = card.getByText(FIELD_LABEL, { exact: true })
    const trigger = card.getByRole("button", { name: `Удалить поле «${FIELD_LABEL}»` })
    try {
      await openConfirm(page, trigger.first(), /Удалить поле\?/, label)
      await expect(alertDialog(page)).toContainText(FIELD_LABEL)
      // Каскад честный: значения удаляются вместе с полем (schema.prisma, onDelete: Cascade).
      await expect(alertDialog(page)).toContainText("Сохранённые значения поля")
      await expect(alertDialog(page)).toContainText("«Сделки»")
      await cancelByButton(page, label)

      await openConfirm(page, trigger.first(), /Удалить поле\?/, label)
      await acceptConfirm(page, label)
    } finally {
      await page.goto("/settings")
      await deleteConfirmFields(page)
    }
  })

  test("этап воронки: кнопка удаления недоступна ровно там, где есть сделки", async ({
    page,
  }) => {
    await page.goto("/settings")
    const stagesCard = page.locator('[data-slot="card"]').filter({ hasText: "Этапы воронки" })
    await expect(stagesCard).toBeVisible()
    // evaluateAll не авто-ожидает: на «Загрузка…» кнопок ещё нет, и проверка
    // ниже падала с rows.length=0 (замер красного прогона: received 0).
    await expect(stagesCard.getByText("Загрузка…")).toBeHidden()
    const rows = await stageDeleteState(stagesCard)
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.some((row) => row.deals > 0)).toBe(true)
    // Инвариант исключения: доступность кнопки === пустоте этапа.
    expect(
      rows
        .filter((row) => row.disabled !== (row.deals > 0))
        .map((row) => `${row.stage}: сделок ${row.deals}, disabled ${row.disabled}`),
    ).toEqual([])
  })

  test("компания: create → правка на detail → удаление только по подтверждению", async ({
    page,
  }) => {
    await sweepCards(page, "/companies", SWEEP, /^Удалить компанию E2E Confirm/, /Удалить компанию\?/, EMPTY.companies)
    await page.getByRole("button", { name: "Добавить компанию" }).click()
    const dialog = page.getByRole("dialog", { name: "Добавить компанию" })
    await dialog.getByLabel("Название *").fill(COMPANY)
    await dialog.getByRole("button", { name: "Создать", exact: true }).click()
    await expect(page.getByText("Компания создана")).toBeVisible()
    await expect(cardOf(page, COMPANY)).toHaveCount(1)
    try {
      // Волна 1: у компании есть правка, и она обязана дойти до списка, а не
      // остаться в памяти формы.
      await page.getByRole("link", { name: COMPANY }).first().click()
      await expect(page.getByRole("heading", { name: COMPANY })).toBeVisible()
      await page.getByRole("button", { name: "Редактировать" }).click()
      await page.locator("#company-name").fill(COMPANY_EDITED)
      await page.getByRole("button", { name: "Сохранить" }).click()
      await expect(page.getByText("Компания обновлена")).toBeVisible()
      await expect(page.getByRole("heading", { name: COMPANY_EDITED })).toBeVisible()

      await page.goto("/companies")
      await settledList(page, EMPTY.companies)
      const cards = cardOf(page, COMPANY)
      await expect(cards).toHaveCount(1)
      await confirmCircle(page, cards, `Удалить компанию ${COMPANY_EDITED}`, /Удалить компанию\?/, [
        COMPANY_EDITED,
        // Каскад честный: CompanyFieldValue — onDelete: Cascade, остальные — SetNull.
        "кастомные поля будут удалены",
      ])
    } finally {
      await sweepCards(page, "/companies", SWEEP, /^Удалить компанию E2E Confirm/, /Удалить компанию\?/, EMPTY.companies)
    }
  })

  test("контакт: диалог называет контакт и обещает настоящую отвязку", async ({ page }) => {
    await sweepCards(page, "/contacts", SWEEP, /^Удалить контакт E2E Confirm/, /Удалить контакт\?/, EMPTY.contacts)
    await page.getByRole("button", { name: "Добавить контакт" }).click()
    const dialog = page.getByRole("dialog", { name: "Добавить контакт" })
    await dialog.getByLabel("Имя *").fill("E2E Confirm")
    await dialog.getByLabel("Фамилия").fill("Контакт")
    await dialog.getByRole("button", { name: "Создать", exact: true }).click()
    await expect(page.getByText("Контакт создан")).toBeVisible()
    const cards = cardOf(page, CONTACT)
    await expect(cards).toHaveCount(1)
    try {
      await confirmCircle(page, cards, `Удалить контакт ${CONTACT}`, /Удалить контакт\?/, [
        CONTACT,
        "Сделки и активности потеряют привязку к контакту",
      ])
    } finally {
      await sweepCards(page, "/contacts", SWEEP, /^Удалить контакт E2E Confirm/, /Удалить контакт\?/, EMPTY.contacts)
    }
  })

  test("проект: удаление через диалог, сделка-основание переживает его", async ({ page }) => {
    await sweepCards(page, "/projects", SWEEP, /^Удалить проект E2E Confirm/, /Удалить проект\?/, EMPTY.projects)
    await createDeal(page)
    await page.goto("/projects")
    await settledList(page, EMPTY.projects)
    await page.getByRole("button", { name: "Новый проект" }).click()
    const dialog = page.getByRole("dialog", { name: "Создать проект" })
    await dialog.getByLabel("Название *").fill(PROJECT)
    await dialog.getByLabel("Сделка *").click()
    // Опции закрытых попапов остаются в DOM, поэтому локатор смотрит только в
    // открытый. Отдельно фиксируется путь мышью: до правки z-index у Positioner
    // попап рисовался ПОД контентом диалога (замер elementFromPoint в живом
    // рендере отдавал label «Описание»), и выбрать сделку мышью было нельзя.
    const popup = page.locator('[data-slot="select-content"][data-open]')
    await expect(popup).toHaveCount(1)
    await popup.getByRole("option", { name: DEAL_TITLE }).click()
    await expect(dialog.getByLabel("Сделка *")).toContainText(DEAL_TITLE)
    await dialog.getByRole("button", { name: "Создать", exact: true }).click()
    await expect(page.getByText("Проект создан")).toBeVisible()
    const cards = cardOf(page, PROJECT)
    await expect(cards).toHaveCount(1)
    try {
      await confirmCircle(page, cards, `Удалить проект ${PROJECT}`, /Удалить проект\?/, [
        PROJECT,
        "Связанные задачи останутся",
      ])
      // Обратная сторона каскада: удаляется проект, а не его сделка.
      await page.goto("/deals")
      await expect(dealCard(page)).toHaveCount(1)
    } finally {
      await sweepCards(page, "/projects", SWEEP, /^Удалить проект E2E Confirm/, /Удалить проект\?/, EMPTY.projects)
      await deleteConfirmDeals(page)
    }
  })

  test("активность: запись истории удаляется только по подтверждению", async ({ page }) => {
    await sweepCards(page, "/activities", SWEEP, /^Удалить активность E2E Confirm/, /Удалить активность\?/, EMPTY.activities)
    await page.getByRole("button", { name: "Добавить активность" }).click()
    const dialog = page.getByRole("dialog", { name: "Добавить активность" })
    await dialog.getByLabel("Заголовок").fill(ACTIVITY)
    await dialog.getByLabel("Содержание *").fill("Запись гейта #166: удаляется через диалог.")
    await dialog.getByRole("button", { name: "Создать", exact: true }).click()
    await expect(page.getByText("Активность добавлена")).toBeVisible()
    const cards = cardOf(page, ACTIVITY)
    await expect(cards).toHaveCount(1)
    try {
      await confirmCircle(page, cards, `Удалить активность ${ACTIVITY}`, /Удалить активность\?/, [
        ACTIVITY,
        // Activity — лист: каскада нет, и обещать нечего, кроме необратимости.
        "Запись исчезнет из истории",
      ])
    } finally {
      await sweepCards(page, "/activities", SWEEP, /^Удалить активность E2E Confirm/, /Удалить активность\?/, EMPTY.activities)
    }
  })

  test("задача: create → правка через единый редактор → delete", async ({ page }) => {
    await sweepCards(page, "/tasks", SWEEP, /^Удалить задачу E2E Confirm/, /Удалить задачу\?/, EMPTY.tasks)
    await page.getByRole("button", { name: "Добавить задачу" }).click()
    const dialog = page.getByRole("dialog", { name: "Создать задачу" })
    await dialog.getByLabel("Название *").fill(TASK)
    await dialog.getByRole("button", { name: "Создать", exact: true }).click()
    await expect(page.getByText("Задача создана")).toBeVisible()
    await expect(cardOf(page, TASK)).toHaveCount(1)
    try {
      await cardOf(page, TASK)
        .first()
        .getByRole("button", { name: `Правка задачи ${TASK}` })
        .click()
      const edit = page.getByRole("dialog", { name: "Правка задачи" })
      await expect(edit).toBeVisible()
      // Правка — не только заголовок: через неё доступны привязки, которые
      // раньше можно было изменить лишь перетаскиванием по доске.
      await expect(edit.getByLabel("Сделка")).toBeVisible()
      await expect(edit.getByLabel("Проект")).toBeVisible()
      await edit.getByLabel("Название *").fill(TASK_EDITED)
      await edit.getByRole("button", { name: "Сохранить" }).click()
      await expect(page.getByText("Задача обновлена")).toBeVisible()
      // Список пересобран инвалидацией, а не новым мутацией-объектом в памяти.
      await expect(cardOf(page, TASK)).toHaveCount(0)
      const edited = cardOf(page, TASK_EDITED)
      await expect(edited).toHaveCount(1)

      await confirmCircle(page, edited, `Удалить задачу ${TASK_EDITED}`, /Удалить задачу\?/, [
        TASK_EDITED,
        "Задача исчезнет из списков сделки и проекта",
      ])
    } finally {
      await sweepCards(page, "/tasks", SWEEP, /^Удалить задачу E2E Confirm/, /Удалить задачу\?/, EMPTY.tasks)
    }
  })
})
