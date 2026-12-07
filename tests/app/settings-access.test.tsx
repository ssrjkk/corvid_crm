// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/trpc/client", () => import("../helpers/trpc-mock").then((m) => ({ trpc: m.trpc })))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))
const permissions = vi.hoisted(() => ({ current: { canWrite: true, canDelete: true, isViewer: false, role: "ADMIN" } }))
vi.mock("@/lib/use-permissions", () => ({
  usePermissions: () => permissions.current,
  permissionsFor: (role: string | null) => ({
    canWrite: role === "ADMIN" || role === "MANAGER",
    canDelete: role === "ADMIN",
    isViewer: role === "VIEWER",
  }),
}))
const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock("sonner", () => ({ toast: toasts }))

import SettingsPage from "@/app/(dashboard)/settings/page"
import {
  mutation,
  queryArgs,
  resetTrpcMock,
  setMutation,
  setQuery,
  utilsMock,
} from "../helpers/trpc-mock"

/**
 * Экран «Настройки» (волна D, пункт 7): отключение сотрудника — действие,
 * которое на глаз неотличимо от удаления, и ровно поэтому его текст важнее
 * самой мутации. Проверки держат три вещи: кто вообще видит раздел, чем
 * помечен отключённый и что диалог не обещает удаление там, где его нет.
 */

const me = { id: "me-1", name: "Админ", email: "admin@example.com", role: "ADMIN" }
const activeUser = {
  id: "user-active",
  name: "Пётр",
  email: "petr@example.com",
  role: "MANAGER",
  disabledAt: null,
}
const disabledUser = {
  id: "user-disabled",
  name: "Иван",
  email: "ivan@example.com",
  role: "VIEWER",
  disabledAt: new Date("2026-12-05T10:00:00.000Z"),
}

let root: Root | null = null
let host: HTMLDivElement

function byLabel(label: string): HTMLElement | undefined {
  return Array.from(document.querySelectorAll<HTMLElement>("button")).find(
    (node) => node.getAttribute("aria-label") === label,
  )
}

async function click(node: HTMLElement) {
  await act(async () => {
    node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }))
  })
}

async function mount() {
  await act(async () => { root?.render(<SettingsPage />) })
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  resetTrpcMock()
  toasts.error.mockClear()
  toasts.success.mockClear()
  permissions.current = { canWrite: true, canDelete: true, isViewer: false, role: "ADMIN" }
  setQuery("pipeline.getStages", { data: [] })
  setQuery("customFields.getAll", { data: { items: [], total: 0, limit: 200, offset: 0 } })
  setQuery("users.me", { data: me })
  setQuery("users.list", { data: [activeUser, disabledUser] })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  host?.remove()
})

describe("настройки: отключение сотрудника", () => {
  it("отключённый помечен, и вместо отключения предлагается включить", async () => {
    await mount()
    expect(document.body.textContent).toContain("Отключён")
    expect(byLabel(`Включить «Иван»`)).toBeTruthy()
    expect(byLabel(`Отключить «Иван»`)).toBeUndefined()
    expect(byLabel(`Отключить «Пётр»`)).toBeTruthy()
  })

  it("включение уходит на сервер без диалога", async () => {
    setMutation("users.setActive", {
      result: { ...activeUser, disabledAt: null, sessionsRevoked: 0 },
    })
    await mount()
    await click(byLabel(`Включить «Иван»`)!)
    expect(mutation("users.setActive").mutate).toHaveBeenCalledWith({
      id: "user-disabled",
      active: true,
    })
    expect(document.querySelector("[role='alertdialog']")).toBeNull()
  })

  it("отключение требует подтверждения, и кнопка говорит «Отключить», а не «Удалить»", async () => {
    setMutation("users.setActive", {
      result: { ...activeUser, disabledAt: new Date("2026-12-07T09:00:00.000Z"), sessionsRevoked: 3 },
    })
    await mount()
    await click(byLabel(`Отключить «Пётр»`)!)
    const dialog = document.querySelector("[role='alertdialog']")
    expect(dialog, "диалог подтверждения не открылся").not.toBeNull()
    expect(dialog!.textContent).toContain("Отключить «Пётр»?")
    // Прежняя кнопка «Удалить» обещала удаление в диалоге, который прямо говорит,
    // что записи сотрудника останутся.
    expect(dialog!.textContent).toContain("Записи сотрудника в CRM останутся.")
    const confirm = Array.from(dialog!.querySelectorAll<HTMLButtonElement>("button"))
      .find((node) => node.textContent?.trim() === "Отключить")
    expect(confirm, "кнопка подтверждения не называется «Отключить»").toBeTruthy()
    expect(dialog!.textContent).not.toContain("Удалить")
    await click(confirm!)
    expect(mutation("users.setActive").mutate).toHaveBeenCalledWith({
      id: "user-active",
      active: false,
    })
  })

  it("успех называется числом отозванных сессий и обновляет список", async () => {
    setMutation("users.setActive", {
      result: { ...activeUser, disabledAt: new Date("2026-12-07T09:00:00.000Z"), sessionsRevoked: 2 },
    })
    await mount()
    await click(byLabel(`Отключить «Пётр»`)!)
    const dialog = document.querySelector("[role='alertdialog']")!
    await click(
      Array.from(dialog.querySelectorAll<HTMLButtonElement>("button"))
        .find((node) => node.textContent?.trim() === "Отключить")!,
    )
    expect(toasts.success).toHaveBeenCalledWith("petr@example.com отключён, сессий отозвано: 2")
    expect(utilsMock("users.list.invalidate")).toHaveBeenCalledTimes(1)
  })

  it("отказ сервера остаётся текстом об ошибке, а не мнимым успехом", async () => {
    const message = "В системе должен остаться хотя бы один активный администратор"
    setMutation("users.setActive", { error: Object.assign(new Error(message), { code: "CONFLICT" }) })
    await mount()
    await click(byLabel(`Отключить «Пётр»`)!)
    const dialog = document.querySelector("[role='alertdialog']")!
    await click(
      Array.from(dialog.querySelectorAll<HTMLButtonElement>("button"))
        .find((node) => node.textContent?.trim() === "Отключить")!,
    )
    expect(toasts.error).toHaveBeenCalledWith(message)
    expect(toasts.success).not.toHaveBeenCalled()
    expect(utilsMock("users.list.invalidate")).not.toHaveBeenCalled()
  })

  it("не администратор не получает ни запроса сотрудников, ни кнопок отключения", async () => {
    permissions.current = { canWrite: true, canDelete: false, isViewer: false, role: "MANAGER" }
    await mount()
    expect(queryArgs("users.list")?.[1]).toMatchObject({ enabled: false })
    expect(byLabel(`Отключить «Пётр»`)).toBeUndefined()
    expect(byLabel(`Включить «Иван»`)).toBeUndefined()
  })
})

/**
 * Пункт 3 аудита на стороне клиента: кнопки «выше/ниже» отправляли `reorder` со
 * списком id, известным странице. Страница знает только `PICKER_INPUT`, поэтому
 * на списке длиннее страницы сервер отказывал «Список полей устарел» — отказ
 * обрезанного списка этот тест и называет прямо.
 */
describe("настройки: порядок кастомных полей", () => {
  const fieldPage = (total: number) => ({
    items: [
      { id: "f1", label: "А", type: "TEXT", options: null, order: 0 },
      { id: "f2", label: "Б", type: "TEXT", options: null, order: 1 },
      { id: "f3", label: "В", type: "TEXT", options: null, order: 2 },
    ],
    total,
    limit: 200,
    offset: 0,
  })

  it("стрелка отправляет сдвиг одного поля, а не весь список id", async () => {
    setQuery("customFields.getAll", { data: fieldPage(3) })
    await mount()
    await click(byLabel(`Переместить поле «Б» ниже`)!)
    expect(mutation("customFields.move").mutate).toHaveBeenCalledWith({
      entityType: "DEAL",
      id: "f2",
      direction: 1,
    })
    expect(mutation("customFields.reorder").mutate).not.toHaveBeenCalled()
  })

  it("обрезанный первой страницей список называется обрезанным", async () => {
    setQuery("customFields.getAll", { data: fieldPage(260) })
    await mount()
    expect(document.body.textContent).toContain("Показаны 3 из 260 полей")
  })
})
