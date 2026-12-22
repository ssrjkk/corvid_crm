import { expect, request as apiRequest, test, type APIRequestContext } from "@playwright/test"
import { listAll } from "./trpc-list"

/**
 * Матрица прав в реальном UI под ролью VIEWER: читать можно всё,
 * писать и удалять нельзя. Серверную часть матрицы покрывают tests/server/*;
 * здесь проверяется, что UI-гейты (canWrite/canDelete) реально скрывают
 * недоступные действия.
 */

const MARKER = "E2E Viewer"
// Settled-гейт на /leads держится на этой строке семени. Якорь — a11y-анкер, а не
// демо-лид: вторую заявку сеет `seed-demo.mjs` именно как вечную, и ни одна спека её
// не конвертирует и не удаляет, в отличие от «Ирины Соколовой» (crm гоняет её через
// NEW→QUALIFIED→CONVERTED).
const LEAD_ANCHOR = "Пётр Галкин"
const SURFACES = [
  { path: "/companies", name: `${MARKER}-компания`, label: /^Удалить компанию/ },
  { path: "/contacts", name: `${MARKER} Зритель`, label: /^Удалить контакт/ },
  { path: "/deals", name: `${MARKER}-сделка`, label: /^Удалить сделку/ },
  { path: "/projects", name: `${MARKER}-проект`, label: /^Удалить проект/ },
  { path: "/activities", name: `${MARKER}-активность`, label: /^Удалить активность/ },
  { path: "/tasks", name: `${MARKER}-задача`, label: /^Удалить задачу/ },
] as const

type Row = { id: string; name?: string; title?: string; firstName?: string }

async function rows(admin: APIRequestContext, router: string) {
  return listAll<Row>(admin, `${router}.getAll`)
}

async function mutate(admin: APIRequestContext, path: string, payload: unknown) {
  const res = await admin.post(`/api/trpc/${path}`, { data: { json: payload } })
  expect(res.ok(), `${path}: ${await res.text()}`).toBe(true)
}

/**
 * Снять по метке всё, что осталось от прерванного или повторного прогона.
 * Нетривиальность проверки ниже — не в счётчике, а в том, что каждая карточка
 * обязана быть видна под VIEWER до требования «кнопки удаления нет».
 */
async function sweepFixtures(admin: APIRequestContext) {
  for (const router of ["projects", "activities", "tasks", "contacts", "deals", "companies"]) {
    for (const row of await rows(admin, router)) {
      const text = `${row.name ?? ""} ${row.title ?? ""} ${row.firstName ?? ""}`
      if (!text.includes(MARKER)) continue
      await mutate(admin, `${router}.delete`, { id: row.id })
    }
  }
}

test.describe("Роль VIEWER: только чтение", () => {
  test("дашборд открывается с данными (чтение разрешено)", async ({ page }) => {
    await page.goto("/dashboard")
    await expect(page.getByRole("heading", { name: "Дашборд" })).toBeVisible()
    await expect(page.getByText("На сумму")).toBeVisible()
  })

  test("сделки: список читается, кнопка «Новая сделка» скрыта", async ({ page }) => {
    await page.goto("/deals")
    await expect(page.getByRole("heading", { name: "Сделки" })).toBeVisible()
    await expect(page.getByText("Новая сделка")).toHaveCount(0)
  })

  test("счета: список читается, кнопок удаления нет", async ({ page }) => {
    await page.goto("/invoices")
    await expect(page.getByRole("heading", { name: "Счета" })).toBeVisible()
    await expect(page.getByLabel(/^Удалить INV-/)).toHaveCount(0)
  })

  test("заявки: список читается, переключатель статуса скрыт", async ({ page }) => {
    await page.goto("/leads")
    await expect(page.getByRole("heading", { name: "Заявки" })).toBeVisible()
    // Переключатель статуса есть только у canWrite (ADMIN/MANAGER). Сначала
    // дожидаемся settled-состояния по якорной карточке, а не по абсолютному числу
    // карточек: иначе утверждение хранит размер семени (заявок две) и краснеет от
    // любого добавленного демо-ряда, а не от слома гейта. Без этого ожидания
    // toHaveCount(0) проходит в состоянии загрузки, до прихода данных.
    await expect(page.locator('[data-slot="card"]').filter({ hasText: LEAD_ANCHOR })).toHaveCount(1)
    // Проверка по combobox, а не по aria-label: снятая подпись не должна
    // «проходить» тест — счёт ролей ловит и безымянный триггер (на /leads
    // других combobox нет).
    await expect(page.locator("[role=combobox]")).toHaveCount(0)
    await expect(page.getByLabel(/^Статус заявки:/)).toHaveCount(0)
  })

  test("настройки: редактор этапов скрыт (ADMIN-only)", async ({ page }) => {
    await page.goto("/settings")
    await expect(page.getByRole("heading", { name: "Настройки" })).toBeVisible()
    await expect(page.getByText("Новый этап")).toHaveCount(0)
  })

  test("безопасность: VIEWER меняет свой пароль, а отзыв сессий просит подтверждение", async ({
    page,
  }) => {
    await page.goto("/settings")
    await expect(
      page.locator('[data-slot="card-title"]').filter({ hasText: "Безопасность" }),
    ).toBeVisible()

    const currentInput = page.getByLabel("Текущий пароль")
    const newInput = page.getByLabel("Новый пароль", { exact: true })
    const repeatInput = page.getByLabel("Повторите новый")
    const submit = page.getByRole("button", { name: "Сменить пароль" })

    const changePassword = async (current: string, next: string) => {
      await currentInput.fill(current)
      await newInput.fill(next)
      await repeatInput.fill(next)
      await submit.click()
    }

    // Неверный текущий пароль обязан отказывать до записи: успех очищает все
    // три поля, ошибка оставляет значения — это и есть признак завершения.
    await changePassword("WrongPassword123", "TempPass12345!")
    await expect(page.getByText("Текущий пароль неверен")).toBeVisible()
    await expect(currentInput).toHaveValue("WrongPassword123")

    let temporaryPassword = false
    try {
      // Индикатор и показ паролей: подсказка считается на клиенте, но тип поля
      // переключается только явной кнопкой.
      await newInput.fill("TempPass12345!")
      await expect(page.getByText("Надёжный")).toBeVisible()
      await expect(newInput).toHaveAttribute("type", "password")
      await page.getByRole("button", { name: "Показать пароли" }).click()
      await expect(newInput).toHaveAttribute("type", "text")
      await page.getByRole("button", { name: "Скрыть пароли" }).click()
      await expect(newInput).toHaveAttribute("type", "password")

      // Меняем демо-пароль и возвращаем: спек не должен ломать setup-viewer
      // повторного прогона. finally восстанавливает пароль, если упало между.
      await changePassword("Test12345!", "TempPass12345!")
      await expect(currentInput).toHaveValue("")
      temporaryPassword = true
      await expect(page.getByText(/^Пароль изменён/).first()).toBeVisible()

      await changePassword("TempPass12345!", "Test12345!")
      await expect(currentInput).toHaveValue("")
      temporaryPassword = false

      // Завершение остальных сессий — разрушительное действие, значит диалог.
      await page.getByRole("button", { name: "Выйти на всех других устройствах" }).click()
      await expect(page.getByRole("alertdialog")).toBeVisible()
      await expect(page.getByText("Завершить все другие сессии?")).toBeVisible()
      await page.getByRole("button", { name: "Отмена" }).click()
      await expect(page.getByRole("alertdialog")).toHaveCount(0)
    } finally {
      if (temporaryPassword) {
        await changePassword("TempPass12345!", "Test12345!").catch(() => {})
      }
    }
  })

  test("волна 1: на всех шести поверхностях удаления нет, даже когда записи есть", async ({
    page,
  }) => {
    // Админ-сессия нужна только чтобы создать якоря. Без записей в списке
    // toHaveCount(0) прошёл бы на пустой странице и не доказал бы, что кнопка
    // скрыта именно из-за canDelete, а не из-за отсутствия данных.
    // Origin берём из открытой страницы, а не из продублированной в спеке поры:
    // единственный источник истины для адреса — baseURL конфига.
    await page.goto("/")
    const admin = await apiRequest.newContext({
      baseURL: new URL(page.url()).origin,
      storageState: "e2e/.auth.json",
    })
    try {
      await sweepFixtures(admin)
      await mutate(admin, "companies.create", { name: `${MARKER}-компания` })
      await mutate(admin, "contacts.create", { firstName: MARKER, lastName: "Зритель" })
      await mutate(admin, "deals.create", { title: `${MARKER}-сделка` })
      await mutate(admin, "activities.create", {
        title: `${MARKER}-активность`,
        content: "Запись для проверки гейта canDelete.",
      })
      await mutate(admin, "tasks.create", { title: `${MARKER}-задача` })
      // Проект обязан иметь сделку-основание — свою, а не демо: параллельный
      // worker (разрушительный круг сделок) снимает чужую запись между чтением
      // списка и create, и вместо проверки гейта получается FK → 500.
      await mutate(admin, "deals.create", { title: `${MARKER}-основа` })
      const dealId = (await rows(admin, "deals")).find(
        (row) => row.title === `${MARKER}-основа`,
      )?.id
      expect(dealId, "сделка-основание не создалась").toBeTruthy()
      await mutate(admin, "projects.create", { name: `${MARKER}-проект`, dealId })

      for (const surface of SURFACES) {
        await page.goto(surface.path)
        const card = page.locator('[data-slot="card"]').filter({ hasText: surface.name })
        // Чтение разрешено: запись видна. Это и есть якорь нетривиальности —
        // без него «ноль кнопок» неотличим от «ноль записей».
        await expect(card).toHaveCount(1)
        // Гейт: ни в карточке, ни на странице кнопки удаления нет.
        await expect(card.getByRole("button", { name: surface.label })).toHaveCount(0)
        await expect(page.getByLabel(surface.label)).toHaveCount(0)
      }
    } finally {
      await sweepFixtures(admin)
      await admin.dispose()
    }
  })
})

/**
 * P1: журнал действий — ADMIN-чтение. VIEWER не видит ссылки в Настройках и
 * не получает содержимое по прямому адресу: сервер отвечает FORBIDDEN, экран
 * объясняет отказ, а не показывает пустой журнал.
 */
test.describe("Аудит действий", () => {
  test("VIEWER не видит ссылку и не читает журнал по прямому адресу", async ({ page }) => {
    await page.goto("/settings")
    await expect(page.getByRole("heading", { name: "Настройки" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Журнал действий" })).toHaveCount(0)

    await page.goto("/settings/audit")
    await expect(page.getByRole("heading", { name: "Журнал действий" })).toBeVisible()
    await expect(
      page.getByText("Журнал действий доступен только администратору."),
    ).toBeVisible()
  })
})
