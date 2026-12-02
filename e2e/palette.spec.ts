import { expect, test, type Page } from "@playwright/test"

/**
 * Гейт #167 — ⌘K-палитра. Замер живой сборки (.evidence/corvid-ui/palette-167.json)
 * показал пять дефектов, и все они исчезают ровно тогда, когда их перестаёт
 * ловить этот файл:
 *
 * 1-3. Escape, клик по подложке и выбор пункта роняли фокус в <body> — Tab
 *      после закрытия снова вёл на бренд «Corvid», а не туда, где пользователь
 *      был. Возврат обязан быть на ОТКРЫВШИЙ элемент, а не на триггер: палитру
 *      открывают и горячей клавишей из середины списка.
 * 4.   Пустой результат не объявлялся: у поля не было aria-describedby, и
 *      скринридер молчал. Объявление обязано совпадать с видимым списком —
 *      поэтому проверка сравнивает текст live-региона с числом реальных
 *      [cmdk-item], а не с ожиданием из головы.
 * 5.   При отвалившихся данных палитра показывала «Ничего не найдено», хотя
 *      искать было негде: правдивый текст обязан назвать причину.
 *
 * Плюс Ctrl+K на русской раскладке (event.key = «л», code = «KeyK») и
 * aria-haspopup/aria-expanded у триггера.
 *
 * #171 поднимает планку третьего пути закрытия: выбор пункта — это НАВИГАЦИЯ,
 * и фокус обязан попасть на заголовок новой страницы (main h1), а не вернуться
 * на открывший элемент старой — иначе скринридер объявляет старый контекст, и
 * Tab продолжается из сайдбара, будто перехода не было. Escape и подложка —
 * по-прежнему возврат на открывший элемент (#167): закрытие без навигации
 * обязано вернуть пользователя туда, где он был.
 *
 * Палитра проверяется в диалоге, а не в исходнике: весь смысл правки в том,
 * что отдаёт браузер после гидрации.
 */

const DIALOG = '[role="dialog"]'
const INPUT = '[cmdk-input]'
const OPENER = 'aside nav a[href="/tasks"]'
// Не getByRole(«button, name /Поиск/»): при открытом диалоге Base UI делает
// остальную страницу inert, и role-селектор триггер не находит. Значение
// aria-haspopup проверяется отдельным ассертом, а не вшито в селектор.
const TRIGGER = 'aside button[aria-haspopup]'

/** Имя процедуры в batched-пути /api/trpc/a,b — как в crm.spec.ts. */
async function blockTrpcProc(page: Page, proc: string) {
  await page.route("**/api/trpc/**", async (route) => {
    const path = new URL(route.request().url()).pathname
    const names = (path.split("/api/trpc/")[1] ?? "").split(",")
    if (names.includes(proc)) await route.abort()
    else await route.fallback()
  })
}

/**
 * Гидратация принимается только по действию самого приложения. Серверный HTML
 * отдаёт и пункт сайдбара с aria-current=«page», и кнопку триггера — по этим
 * атрибутам не узнать, что useEffect со слушателем Ctrl+K уже зарегистрирован
 * (замер: синтетический keydown сразу после page.goto не открывает диалог,
 * через 1.5с — открывает). Клик по триггеру — честный признак: он работает
 * только когда React жив, а слушатель вешается тем же коммитом.
 */
async function gotoDashboard(page: Page) {
  await page.goto("/dashboard")
  const trigger = page.locator(TRIGGER)
  await expect(trigger, "в сайдбаре нет кнопки палитры с aria-haspopup").toBeVisible()
  await trigger.click()
  await expect(page.locator(DIALOG)).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.locator(DIALOG)).toHaveCount(0)
}

function isFocused(page: Page, selector: string) {
  return page.evaluate(
    (sel) => document.activeElement === document.querySelector(sel),
    selector,
  )
}

/**
 * Что палитра говорит и что пользователь реально видит — из одного чтения DOM,
 * иначе сравнение числа и объявления разъезжается между двумя evaluate.
 */
function announcement(page: Page) {
  return page.evaluate(() => {
    const root = document.querySelector("[cmdk-root]")
    const visible = Array.from(root?.querySelectorAll("[cmdk-item]") ?? []).filter((el) => {
      const box = el.getBoundingClientRect()
      return box.width > 0 && box.height > 0
    }).length
    const live = document.querySelector('[role="dialog"] [role="status"]')
    return {
      visible,
      announced: (live?.textContent ?? "").replace(/\s+/g, " ").trim(),
    }
  })
}

async function openFromOpener(page: Page) {
  await page.locator(OPENER).focus()
  await page.keyboard.press("Control+k")
  await expect(page.locator(DIALOG)).toBeVisible()
}

test.describe("⌘K-палитра: фокус, раскладка и объявления (#167)", () => {
  test("Escape возвращает фокус на открывший элемент", async ({ page }) => {
    await gotoDashboard(page)
    const trigger = page.locator(TRIGGER)
    await expect(trigger).toHaveAttribute("aria-haspopup", "dialog")
    await expect(trigger).toHaveAttribute("aria-expanded", "false")

    await openFromOpener(page)
    // Base UI изолирует фон через inert и aria-modal не ставит — контракт
    // модального диалога держится явным атрибутом компонента.
    await expect(page.locator(DIALOG)).toHaveAttribute("aria-modal", "true")
    await expect(trigger).toHaveAttribute("aria-expanded", "true")
    // Открыть палитру и не попасть в поле поиска — значит заставить человека
    // печатать в пустоту.
    await expect(page.locator(INPUT)).toBeFocused()

    await page.keyboard.press("Escape")
    await expect(page.locator(DIALOG)).toHaveCount(0)
    await expect
      .poll(() => isFocused(page, OPENER), { timeout: 10_000, message: "фокус не вернулся на ссылку-открыватель" })
      .toBe(true)
    await expect(trigger).toHaveAttribute("aria-expanded", "false")
  })

  test("клик по подложке — тот же возврат фокуса", async ({ page }) => {
    await gotoDashboard(page)
    await openFromOpener(page)
    await page.locator('[data-slot="dialog-overlay"]').click({ position: { x: 20, y: 20 } })
    await expect(page.locator(DIALOG)).toHaveCount(0)
    await expect
      .poll(() => isFocused(page, OPENER), { timeout: 10_000, message: "фокус не вернулся после подложки" })
      .toBe(true)
  })

  test("выбор пункта уводит фокус на заголовок новой страницы (#171)", async ({ page }) => {
    await gotoDashboard(page)
    await openFromOpener(page)
    await page.fill(INPUT, "Счета")
    const highlighted = page.locator('[cmdk-item][aria-selected="true"]').first()
    await expect(highlighted).toHaveText(/Счета/)
    await page.keyboard.press("Enter")

    await expect(page).toHaveURL(/\/invoices$/)
    await expect(page.locator(DIALOG)).toHaveCount(0)
    // Фокус обязан быть на main h1 НОВОЙ страницы («Счета»), а не на открывшем
    // элементе старой: скринридер объявляет заголовок, Tab идёт из содержимого.
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const h1 = document.querySelector("main h1")
            if (!h1 || document.activeElement !== h1) return null
            return (h1.textContent ?? "").replace(/\s+/g, " ").trim()
          }),
        { timeout: 10_000, message: "фокус не попал на заголовок новой страницы" },
      )
      .toBe("Счета")
  })

  test("Ctrl+K открывается на русской раскладке", async ({ page }) => {
    await gotoDashboard(page)
    // Тот же физический клавиш, что отдаёт русская раскладка: key="л", code="KeyK".
    await page.evaluate(() =>
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "л",
          code: "KeyK",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    )
    await expect(page.locator(DIALOG)).toBeVisible()
    await expect(page.locator(INPUT)).toBeFocused()
  })

  test("live-регион объявляет ровно столько, сколько видно", async ({ page }) => {
    await gotoDashboard(page)
    await openFromOpener(page)

    const live = page.locator(`${DIALOG} [role="status"]`)
    await expect(live).toHaveCount(1)
    await expect(live).toHaveAttribute("aria-live", "polite")
    // Связь поля с объявлением: без неё скринридер не прочитает live-регион,
    // даже когда он есть и правильный. Пустой id — тоже провал, поэтому он
    // проверяется отдельно, а не подмешивается в toHaveAttribute.
    const liveId = (await live.getAttribute("id")) ?? ""
    expect(liveId, "у live-региона нет id — на него нельзя сослаться").toBeTruthy()
    await expect(page.locator(INPUT)).toHaveAttribute("aria-describedby", liveId)

    await page.fill(INPUT, "сч")
    // Позитивный контроль: сравнение «объявлено == видно» проходило бы и на
    // пустом списке («Результатов: 0» против нуля пунктов).
    await expect
      .poll(async () => (await announcement(page)).visible, { timeout: 10_000 })
      .toBeGreaterThan(0)
    await expect
      .poll(async () => {
        const { visible, announced } = await announcement(page)
        return announced === `Результатов: ${visible}`
      }, { timeout: 10_000, message: "live-регион не совпадает с видимым списком" })
      .toBe(true)
  })

  test("пустой результат объявляется, а не молчит", async ({ page }) => {
    await gotoDashboard(page)
    await openFromOpener(page)
    await page.fill(INPUT, "zzzqwe123")

    await expect(page.locator(`${DIALOG} [cmdk-empty]`)).toHaveText("Ничего не найдено")
    await expect
      .poll(async () => {
        const { visible, announced } = await announcement(page)
        return visible === 0 && announced === "Ничего не найдено"
      }, { timeout: 10_000, message: "пустой результат не объявлен" })
      .toBe(true)
  })

  test("при отвалившихся данных пустой результат называет причину", async ({ page }) => {
    await blockTrpcProc(page, "deals.getAll")
    await gotoDashboard(page)
    await openFromOpener(page)

    const dialog = page.locator(DIALOG)
    // Ретраи TanStack (3 с backoff) = ~7с, поэтому таймаут выше дефолтных 5с.
    await expect(
      dialog.getByRole("alert").filter({ hasText: "Не удалось загрузить данные для поиска" }),
    ).toBeVisible({ timeout: 20_000 })

    await page.fill(INPUT, "абвгдеж")
    const truthful = "Нет совпадений в разделах навигации: данные для поиска не загрузились"
    // Видимый текст берётся из [cmdk-empty]: live-регион несёт ту же фразу, и
    // getByText по всему диалогу упёрся бы в strict mode.
    await expect(dialog.locator("[cmdk-empty]")).toHaveText(truthful)
    await expect(dialog.getByText("Ничего не найдено", { exact: true })).toHaveCount(0)
    await expect
      .poll(async () => (await announcement(page)).announced === truthful, {
        timeout: 10_000,
        message: "объявление о пустом результате врёт при сбое данных",
      })
      .toBe(true)
  })
})
