import { expect, type Locator, type Page } from "@playwright/test"

/**
 * Общий круг удаления через <ConfirmDelete> (e2e/destructive-confirm.spec.ts,
 * регресс в e2e/custom-fields.spec.ts).
 *
 * Диалог ищется по роли alertdialog, а не по data-slot: getByRole работает
 * через реальное дерево доступности браузера, поэтому пройденный запрос сам по
 * себе доказывает, что роль отдана (для ConfirmDelete это AlertDialog, а не
 * обычное dialog-окно — у удаления фокус должен стартовать на отмене).
 *
 * ВАЖНО про survivor: открытое модальное окно закрывает фон от дерева
 * доступности, поэтому survivor обязан быть DOM-локатором (getByText,
 * getByLabel, [data-slot=…]), но НЕ getByRole. Замер
 * ../.evidence/corvid-ui/aria-hidden-probe.json: при открытом диалоге
 * getByRole("link") даёт 0 совпадений (было 3), а тот же узел остаётся в DOM
 * (css-якоря: 3, getByText exact: 1, getByLabel: 1; aria-hidden="true" на
 * div.flex.min-h-dvh). После Escape role-ссылки снова 3 — скрытие временное и
 * для AT корректное, так что требовать его не нужно.
 */

export function alertDialog(page: Page) {
  return page.getByRole("alertdialog")
}

/**
 * Один клик по опасной кнопке: запись обязана остаться на месте, а вместо её
 * исчезновения должен открыться диалог с названием записи и фокусом на «Отмена».
 * Возвращает локатор диалога.
 */
export async function openConfirm(
  page: Page,
  trigger: Locator,
  heading: RegExp,
  survivor: Locator,
) {
  await expect(trigger).toBeEnabled()
  // Класс ловушки: role-локатор фона под открытым диалогом не разрешится никогда
  // (шапка файла + aria-hidden-probe.json). Падать должно здесь и с внятной
  // причиной, а не выглядеть как «запись исчезла от одного клика». toString, не
  // describe: в 1.65 describe(description) — сеттер, возвращающий Locator.
  const survivorDesc = survivor.toString()
  if (survivorDesc.includes("getByRole")) {
    throw new Error(
      `survivor при открытом диалоге обязан быть DOM-локатором, не getByRole: ${survivorDesc}`,
    )
  }
  await trigger.click()
  const dialog = alertDialog(page)
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole("heading", { name: heading })).toBeVisible()
  // Суть гейта: после клика запись ещё жива.
  await expect(survivor).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Отмена" })).toBeFocused()
  return dialog
}

export async function cancelByButton(page: Page, survivor: Locator) {
  await alertDialog(page).getByRole("button", { name: "Отмена" }).click()
  await expect(alertDialog(page)).toHaveCount(0)
  await expect(survivor).toBeVisible()
}

export async function cancelByEscape(page: Page, survivor: Locator) {
  await page.keyboard.press("Escape")
  await expect(alertDialog(page)).toHaveCount(0)
  await expect(survivor).toBeVisible()
}

export async function acceptConfirm(page: Page, survivor: Locator) {
  await alertDialog(page).getByRole("button", { name: "Удалить", exact: true }).click()
  await expect(alertDialog(page)).toHaveCount(0)
  await expect(survivor).toHaveCount(0)
}

/** Короткий путь для самоочистки других специк: открыть и принять. */
export async function deleteViaConfirm(
  page: Page,
  trigger: Locator,
  heading: RegExp,
  survivor: Locator,
) {
  await openConfirm(page, trigger, heading, survivor)
  await acceptConfirm(page, survivor)
}
