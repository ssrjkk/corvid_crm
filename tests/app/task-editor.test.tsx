// @vitest-environment jsdom
import { act, type ComponentProps } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createRoot, type Root } from "react-dom/client"

vi.mock("@/lib/trpc/client", () => import("../helpers/trpc-mock").then((m) => ({ trpc: m.trpc })))
const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock("sonner", () => ({ toast: toasts }))

import { TaskEditor } from "@/components/task-editor"
import { PICKER_INPUT } from "@/lib/list-limits"
import {
  mutation,
  queryArgs,
  resetTrpcMock,
  setMutation,
  setQuery,
  utilsMock,
} from "../helpers/trpc-mock"

type Task = ComponentProps<typeof TaskEditor>["task"]

function makeTask(): Task {
  const createdAt = new Date("2026-12-01T10:00:00.000Z")
  const updatedAt = new Date("2026-12-01T11:00:00.000Z")
  return {
    id: "task-1",
    title: "Исходная задача",
    description: "Исходное описание",
    status: "TODO",
    priority: "HIGH",
    dueDate: new Date("2026-12-10T00:00:00.000Z"),
    completedAt: null,
    assigneeId: null,
    assignee: null,
    dealId: "deal-205",
    projectId: "project-205",
    createdAt,
    updatedAt,
    deal: {
      id: "deal-205", title: "Выбранная сделка за страницей", tags: null, description: null,
      value: null, currency: "RUB", status: "OPEN", stageId: null, companyId: null,
      contactId: null, ownerId: null, closedAt: null, createdAt, updatedAt,
    },
    project: {
      id: "project-205", name: "Выбранный проект за страницей", description: null,
      status: "PLANNING", startDate: null, deadline: null, dealId: "deal-205", createdAt, updatedAt,
    },
  }
}

const emptyPage = { items: [], total: 0, limit: 200, offset: 0 }
const emptyDirectory = { items: [], total: 0, limit: 200 }
let root: Root | null = null
let host: HTMLDivElement

async function renderEditor(task: Task) {
  await act(async () => { root?.render(<TaskEditor task={task} />) })
}

async function mount(task = makeTask()) {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  await renderEditor(task)
}

function button(label: string, within: ParentNode = document.body): HTMLButtonElement {
  const found = Array.from(within.querySelectorAll<HTMLButtonElement>("button"))
    .find((node) => (node.getAttribute("aria-label") ?? node.textContent?.trim()) === label)
  expect(found, `Нет кнопки «${label}»`).toBeTruthy()
  return found!
}

function field<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id)
  expect(found, `Нет поля ${id}`).toBeTruthy()
  return found as T
}

function trigger(): HTMLButtonElement {
  return host.querySelector<HTMLButtonElement>("[data-slot='dialog-trigger']")!
}

async function click(node: HTMLElement) {
  await act(async () => {
    node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }))
  })
}

async function openEditor() {
  await click(trigger())
  expect(document.querySelector("[role='dialog']")).not.toBeNull()
  expect(trigger().getAttribute("aria-expanded")).toBe("true")
}

async function setText(id: string, value: string) {
  const node = field<HTMLInputElement | HTMLTextAreaElement>(id)
  const prototype = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(node, value)
    node.dispatchEvent(new Event("input", { bubbles: true }))
    node.dispatchEvent(new Event("change", { bubbles: true }))
  })
  expect(node.value).toBe(value)
}

async function save() {
  expect(button("Сохранить").disabled).toBe(false)
  const form = document.querySelector("[role='dialog'] form")
  expect(form).not.toBeNull()
  await act(async () => {
    form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  })
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  resetTrpcMock()
  toasts.error.mockClear()
  toasts.success.mockClear()
  setQuery("deals.getAll", { data: emptyPage })
  setQuery("projects.getAll", { data: emptyPage })
  setQuery("users.assignable", { data: emptyDirectory })
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  host?.remove()
})

describe("TaskEditor: relation query safety", () => {
  it.each([
    ["deals", "pending"],
    ["projects", "pending"],
    ["deals", "failed"],
    ["projects", "failed"],
    ["deals", "cached-error"],
    ["projects", "cached-error"],
  ] as const)("omits %s when %s without suppressing the healthy relation", async (kind, state) => {
    const task = makeTask()
    setQuery(`${kind}.getAll`, state === "pending"
      ? { isPending: true }
      : { isError: true, error: new Error("503"), ...(state === "cached-error" ? { data: emptyPage } : {}) })
    await mount(task)
    expect(queryArgs(`${kind}.getAll`)?.[1]).toMatchObject({ enabled: false })
    await openEditor()
    expect(queryArgs(`${kind}.getAll`)).toEqual([PICKER_INPUT, { enabled: true }])
    const relation = kind === "deals" ? "deal" : "project"
    const healthy = kind === "deals" ? "project" : "deal"
    expect(field<HTMLButtonElement>(`task-edit-${relation}`).disabled).toBe(true)
    expect(field<HTMLButtonElement>(`task-edit-${healthy}`).disabled).toBe(false)
    await setText("task-edit-title", "Правка без потери привязки")
    await save()
    expect(mutation("tasks.update").mutate).toHaveBeenCalledTimes(1)
    const input = mutation("tasks.update").mutate.mock.calls[0][0]
    expect(input).not.toHaveProperty(`${relation}Id`)
    expect(input).toMatchObject({
      title: "Правка без потери привязки",
      expectedUpdatedAt: task.updatedAt,
      [`${healthy}Id`]: task[`${healthy}Id`],
    })
  })

  it("omits both relations while both pickers are pending", async () => {
    setQuery("deals.getAll", { isPending: true })
    setQuery("projects.getAll", { isPending: true })
    await mount()
    await openEditor()
    await save()
    const input = mutation("tasks.update").mutate.mock.calls[0][0]
    expect(input).not.toHaveProperty("dealId")
    expect(input).not.toHaveProperty("projectId")
  })

  it("labels and preserves selected relations beyond the first 200 rows", async () => {
    const task = makeTask()
    setQuery("deals.getAll", { data: {
      ...emptyPage, total: 205,
      items: Array.from({ length: 200 }, (_, index) => ({ id: `deal-${index}`, title: `Сделка ${index}` })),
    } })
    setQuery("projects.getAll", { data: {
      ...emptyPage, total: 205,
      items: Array.from({ length: 200 }, (_, index) => ({ id: `project-${index}`, name: `Проект ${index}` })),
    } })
    await mount(task)
    await openEditor()
    expect(field("task-edit-deal").textContent).toContain(task.deal!.title)
    expect(field("task-edit-project").textContent).toContain(task.project!.name)
    await save()
    expect(mutation("tasks.update").mutate).toHaveBeenCalledWith(expect.objectContaining({
      dealId: task.dealId, projectId: task.projectId,
    }))
  })

  it("sends explicit nulls for loaded empty pickers and cleared fields, then invalidates on success", async () => {
    const task = { ...makeTask(), dealId: null, deal: null, projectId: null, project: null }
    await mount(task)
    await openEditor()
    await setText("task-edit-title", "Сохранённая правка")
    await setText("task-edit-description", "  ")
    await setText("task-edit-due", "")
    await save()
    expect(mutation("tasks.update").mutate).toHaveBeenCalledWith({
      id: task.id,
      expectedUpdatedAt: task.updatedAt,
      title: "Сохранённая правка",
      description: null,
      status: task.status,
      priority: task.priority,
      dueDate: null,
      dealId: null,
      projectId: null,
      assigneeId: null,
    })
    expect(utilsMock("tasks.getAll.invalidate")).toHaveBeenCalledTimes(1)
    expect(utilsMock("analytics.getTaskWidgets.invalidate")).toHaveBeenCalledTimes(1)
    expect(toasts.success).toHaveBeenCalledWith("Задача обновлена")
    expect(trigger().getAttribute("aria-expanded")).toBe("false")
  })
})

describe("TaskEditor: исполнитель (волна F)", () => {
  it("держит исполнителя из задачи, даже когда справочник его не знает", async () => {
    // Отключённый сотрудник выпадает из `users.assignable`, но остаётся в
    // задаче: правка соседнего поля не должна молча снимать исполнителя.
    const task = {
      ...makeTask(),
      dealId: null, deal: null, projectId: null, project: null,
      assigneeId: "user-9",
      assignee: { id: "user-9", name: "Иван Петров" },
    }
    await mount(task)
    await openEditor()
    expect(field<HTMLButtonElement>("task-edit-assignee").textContent).toContain("Иван Петров")
    expect(field<HTMLButtonElement>("task-edit-assignee").disabled).toBe(false)
    await save()
    expect(mutation("tasks.update").mutate).toHaveBeenLastCalledWith(
      expect.objectContaining({ assigneeId: "user-9" })
    )
  })

  it.each([
    ["pending", { isPending: true }],
    ["failed", { isError: true, error: new Error("503") }],
  ])("%s справочник исполнителей: поле закрыто и assigneeId не отправляется", async (_label, config) => {
    const task = {
      ...makeTask(),
      dealId: null, deal: null, projectId: null, project: null,
      assigneeId: "user-9",
      assignee: { id: "user-9", name: "Иван Петров" },
    }
    setQuery("users.assignable", config)
    await mount(task)
    await openEditor()
    expect(field<HTMLButtonElement>("task-edit-assignee").disabled).toBe(true)
    await save()
    const input = mutation("tasks.update").mutate.mock.calls[0][0]
    expect(input).not.toHaveProperty("assigneeId")
    expect(input).toMatchObject({ id: task.id, title: task.title })
  })

  it("честно говорит, что список сотрудников обрезан потолком", async () => {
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
    await openEditor()
    expect(document.body.textContent).toContain("Показаны 200 из 260 активных сотрудников")
  })
})

describe("TaskEditor: captured edit version", () => {
  it("captures on open, retains text and version across prop changes and conflicts, refreshes only on reopen", async () => {
    const mounted = makeTask()
    await mount(mounted)
    const atOpen = { ...mounted, title: "Свежая задача до открытия", updatedAt: new Date(mounted.updatedAt.getTime() + 1000) }
    await renderEditor(atOpen)
    await openEditor()
    expect(field<HTMLInputElement>("task-edit-title").value).toBe(atOpen.title)
    await setText("task-edit-title", "Мой несохранённый заголовок")
    await setText("task-edit-description", "Мой несохранённый текст")

    const changed = {
      ...atOpen, title: "Заголовок другого редактора", description: "Чужой текст",
      status: "DONE" as const, updatedAt: new Date(atOpen.updatedAt.getTime() + 1),
    }
    await renderEditor(changed)
    const message = "Задача уже изменена. Откройте её заново и повторите правку."
    setMutation("tasks.update", { error: Object.assign(new Error(message), { code: "CONFLICT" }) })
    await save()
    expect(mutation("tasks.update").mutate).toHaveBeenLastCalledWith(expect.objectContaining({
      expectedUpdatedAt: atOpen.updatedAt,
      title: "Мой несохранённый заголовок",
      description: "Мой несохранённый текст",
      status: atOpen.status,
    }))
    expect(toasts.error).toHaveBeenCalledWith(message)
    expect(trigger().getAttribute("aria-expanded")).toBe("true")
    expect(field<HTMLInputElement>("task-edit-title").value).toBe("Мой несохранённый заголовок")
    expect(field<HTMLTextAreaElement>("task-edit-description").value).toBe("Мой несохранённый текст")
    expect(utilsMock("tasks.getAll.invalidate")).not.toHaveBeenCalled()
    expect(utilsMock("analytics.getTaskWidgets.invalidate")).not.toHaveBeenCalled()
    expect(toasts.success).not.toHaveBeenCalled()

    const latest = { ...changed, updatedAt: new Date(changed.updatedAt.getTime() + 1) }
    await renderEditor(latest)
    await save()
    expect(mutation("tasks.update").mutate).toHaveBeenCalledTimes(2)
    expect(mutation("tasks.update").mutate).toHaveBeenLastCalledWith(expect.objectContaining({
      expectedUpdatedAt: atOpen.updatedAt, title: "Мой несохранённый заголовок",
    }))
    expect(trigger().getAttribute("aria-expanded")).toBe("true")

    await click(button("Закрыть"))
    await openEditor()
    expect(field<HTMLInputElement>("task-edit-title").value).toBe(latest.title)
    expect(field<HTMLTextAreaElement>("task-edit-description").value).toBe(latest.description)
    setMutation("tasks.update", {})
    await save()
    expect(mutation("tasks.update").mutate).toHaveBeenLastCalledWith(expect.objectContaining({
      expectedUpdatedAt: latest.updatedAt, title: latest.title, status: "DONE",
    }))
    expect(trigger().getAttribute("aria-expanded")).toBe("false")
  })
})
