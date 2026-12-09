// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/trpc/client", () => import("../helpers/trpc-mock").then((m) => ({ trpc: m.trpc })))
vi.mock("@/lib/use-permissions", () => ({
  usePermissions: () => ({ canWrite: true, canDelete: true, role: "ADMIN" }),
}))
const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock("sonner", () => ({ toast: toasts }))

import TasksPage from "@/app/(dashboard)/tasks/page"
import { mutation, queryArgs, resetTrpcMock, setQuery } from "../helpers/trpc-mock"

/**
 * Экран «Задачи» (волна F): исполнитель выбирается при создании, а не только при
 * правке, и пустой справочник не должен превращаться в «сотрудников нет».
 */

const emptyPage = { items: [], total: 0, limit: 20, offset: 0 }
const directory = { items: [{ id: "user-1", name: "Анна" }], total: 1, limit: 200 }

let root: Root | null = null
let host: HTMLDivElement

function field<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id)
  expect(found, `Нет поля ${id}`).toBeTruthy()
  return found as T
}

async function mount() {
  await act(async () => { root?.render(<TasksPage />) })
}

function trigger(): HTMLButtonElement {
  const found = host.querySelector<HTMLButtonElement>("[data-slot='dialog-trigger']")
  expect(found, "Нет кнопки «Добавить задачу»").toBeTruthy()
  return found!
}

async function openForm() {
  await act(async () => {
    trigger().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }))
  })
  expect(document.querySelector("[role='dialog']")).not.toBeNull()
}

async function setText(id: string, value: string) {
  const node = field<HTMLInputElement>(id)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(node, value)
    node.dispatchEvent(new Event("input", { bubbles: true }))
    node.dispatchEvent(new Event("change", { bubbles: true }))
  })
}

async function submit() {
  const form = document.querySelector("[role='dialog'] form")
  expect(form).not.toBeNull()
  await act(async () => {
    form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  })
}

function sentInput() {
  expect(mutation("tasks.create").mutate).toHaveBeenCalledTimes(1)
  return mutation("tasks.create").mutate.mock.calls[0][0]
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  resetTrpcMock()
  toasts.error.mockClear()
  toasts.success.mockClear()
  setQuery("tasks.getAll", { data: emptyPage })
  setQuery("users.assignable", { data: directory })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  host?.remove()
})

describe("создание задачи с исполнителем", () => {
  it("справочник нужен только открытой форме и остаётся доступным в ней", async () => {
    await mount()
    expect(queryArgs("users.assignable")?.[1]).toMatchObject({ enabled: false })
    await openForm()
    expect(queryArgs("users.assignable")).toEqual([undefined, { enabled: true }])
    expect(field<HTMLButtonElement>("task-create-assignee").disabled).toBe(false)
    expect(field<HTMLButtonElement>("task-create-assignee").textContent).toContain("Не назначен")
  })

  it.each([
    ["не загружен", { isPending: true }],
    ["упал", { isError: true, error: new Error("503") }],
  ])("не отправляет assigneeId, пока справочник %s", async (_label, config) => {
    setQuery("users.assignable", config)
    await mount()
    await openForm()
    expect(field<HTMLButtonElement>("task-create-assignee").disabled).toBe(true)
    await setText("title", "Задача без известного исполнителя")
    await submit()
    const input = sentInput()
    expect(input).not.toHaveProperty("assigneeId")
    expect(input).toMatchObject({ title: "Задача без известного исполнителя" })
  })

  it("говорит про обрезанный список сотрудников тем же текстом, что и правка", async () => {
    setQuery("users.assignable", {
      data: {
        limit: 200,
        total: 260,
        items: Array.from({ length: 200 }, (_, index) => ({
          id: `user-${index}`,
          name: `Сотрудник ${index}`,
        })),
      },
    })
    await mount()
    await openForm()
    expect(document.body.textContent).toContain("Показаны 200 из 260 активных сотрудников")
  })

  it("показывает исполнителя в карточке после обновления списка", async () => {
    setQuery("tasks.getAll", {
      data: {
        ...emptyPage,
        total: 1,
        items: [{
          id: "task-1", title: "Отправить счёт", description: null, status: "TODO",
          priority: "MEDIUM", dueDate: null, completedAt: null,
          dealId: null, deal: null, projectId: null, project: null,
          assigneeId: "user-1", assignee: { id: "user-1", name: "Анна" },
          createdAt: new Date("2026-12-01T10:00:00.000Z"),
          updatedAt: new Date("2026-12-01T10:00:00.000Z"),
        }],
      },
    })
    await mount()
    expect(document.body.textContent).toContain("Исполнитель: Анна")
  })
})
