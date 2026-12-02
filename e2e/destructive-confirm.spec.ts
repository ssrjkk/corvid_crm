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
 * Живой замер до правки (.evidence/corvid-ui/ui-probe3.json, deleteUI):
 * созданная пробою сделка исчезала после одного клика по «Удалить» —
 * dialogAppeared=false, stillThere=false. Теперь клик обязан только открыть
 * AlertDialog; исчезнуть запись может после явного подтверждения.
 *
 * Проверяются три реальных места удаления (сделка, счёт, кастомное поле) и
 * полный круг в первом из них: отмена кнопкой, отмена Escape, возврат фокуса на
 * триггер, удаление только по подтверждению.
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
 *    (замер: ../.evidence/corvid-ui/aria-hidden-probe.json — role-ссылки 3→0,
 *    css-якоря остаются 3);
 * 2) списки читаются после загрузки и только относительными счётчиками:
 *    .first() на «Загрузка…» даёт прошлую запись (замер красного прогона:
 *    вместо созданного INV-0002 прочитали демо-INV-0001), а несколько карточек
 *    с одним заголовком от ретраев ломают strict mode (замер: resolved to 3).
 *
 * Самоочистка: try/finally. Остатки от прерванных прогонов (созданных ДО этого
 * запуска) вычищаются отдельно — e2e-сьют не угадывает чужие записи:
 * ../.evidence/corvid-ui/sweep-e2e-invoices.mjs.
 */

const DEAL_TITLE = "E2E Confirm-сделка"
const FIELD_LABEL = "E2E Confirm поле"
const ITEM_NAME = "E2E Confirm позиция"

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
      /Удалить счёт\?/,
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
      await openConfirm(page, trigger, /Удалить счёт\?/, row())
      await expect(alertDialog(page)).toContainText(number)
      await expect(alertDialog(page)).toContainText("Позиции счёта будут удалены")
      await cancelByButton(page, row())

      await openConfirm(page, trigger, /Удалить счёт\?/, row())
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
})
