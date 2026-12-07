// @vitest-environment jsdom
import { act, type ComponentProps } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider, type UseMutationOptions } from "@tanstack/react-query"
import { KeyboardSensor, PointerSensor, type DndContext, type DragEndEvent, type DragStartEvent } from "@dnd-kit/core"
import type { RouterOutputs } from "@/server/routers/_app"

type TaskPage = RouterOutputs["tasks"]["getAll"]
type Task = TaskPage["items"][number]
type Status = Task["status"]
type PageInput = { status: Status; take: number; skip: number }
type StatusInput = { id: string; status: Status }

const server = vi.hoisted(() => ({ getAll: vi.fn(), updateStatus: vi.fn(), invalidate: vi.fn() }))
const permissions = vi.hoisted(() => ({ canWrite: true }))
const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
const dnd = vi.hoisted(() => ({
  props: undefined as ComponentProps<typeof DndContext> | undefined,
  started: vi.fn(), cancelled: vi.fn(),
}))

// Keep real query keys, pending lifecycle, cache invalidation and dnd sensors.
// Only the transport is in-memory; no server, database or extra test dependency.
vi.mock("@/lib/trpc/client", async () => {
  const { useQuery, useMutation, useQueryClient } = await import("@tanstack/react-query")
  return { trpc: {
    tasks: {
      getAll: {
        useQuery: (input: PageInput) => useQuery({
          queryKey: ["tasks", "getAll", input],
          queryFn: (): Promise<TaskPage> => server.getAll(input),
        }),
      },
      updateStatus: {
        useMutation: (options: UseMutationOptions<Task, Error, StatusInput>) => useMutation({
          ...options,
          mutationFn: (input: StatusInput): Promise<Task> => server.updateStatus(input),
        }),
      },
    },
    useUtils: () => {
      const client = useQueryClient()
      const procedure = (group: string, name: string) => ({
        invalidate: () => {
          server.invalidate(`${group}.${name}`)
          return client.invalidateQueries({ queryKey: [group, name] })
        },
      })
      return {
        tasks: { getAll: procedure("tasks", "getAll") },
        analytics: {
          getTaskWidgets: procedure("analytics", "getTaskWidgets"),
          getSummary: procedure("analytics", "getSummary"),
        },
        deals: { getById: procedure("deals", "getById") },
        projects: { getById: procedure("projects", "getById") },
      }
    },
  } }
})
vi.mock("@/lib/use-permissions", () => ({ usePermissions: () => permissions }))
vi.mock("sonner", () => ({ toast: toasts }))
vi.mock("@/components/task-editor", () => ({
  TaskEditor: ({ task }: { task: Task }) => (
    <button aria-label={`Правка задачи ${task.title}`} data-version={task.updatedAt.toISOString()} />
  ),
}))
vi.mock("@dnd-kit/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@dnd-kit/core")>()
  return {
    ...actual,
    DndContext: (props: ComponentProps<typeof DndContext>) => {
      dnd.props = props
      return <actual.DndContext
        {...props}
        onDragStart={(event) => { dnd.started(event); props.onDragStart?.(event) }}
        onDragCancel={(event) => { dnd.cancelled(event); props.onDragCancel?.(event) }}
      />
    },
  }
})

import TasksBoardPage from "@/app/(dashboard)/tasks/board/page"
import { clampSkip, LIST_PAGE_DEFAULT, LIST_PAGE_MAX } from "@/lib/list-limits"
import { taskStatusLabels } from "@/lib/labels"

const statuses: Status[] = ["TODO", "IN_PROGRESS", "REVIEW", "DONE", "CANCELLED"]
let root: Root | null = null
let host: HTMLDivElement
let client: QueryClient
let rows: Task[]
let failedStatus: Status | null
let readGate: Promise<void> | null
let readGateStatus: Status | null

function task(status: Status, n: number): Task {
  return {
    id: `${status}-${n}`, title: `${status} задача ${n}`, status, priority: "MEDIUM",
    description: null, dueDate: null, completedAt: null,
    dealId: null, deal: null, projectId: null, project: null, assigneeId: null, assignee: null,
    createdAt: new Date("2026-12-01T10:00:00.000Z"),
    updatedAt: new Date("2026-12-01T11:00:00.000Z"),
  }
}

function seed(counts: Partial<Record<Status, number>>) {
  rows = statuses.flatMap((status) => Array.from({ length: counts[status] ?? 0 }, (_, i) => task(status, i + 1)))
}

function confirm(input: StatusInput): Task {
  const current = rows.find((row) => row.id === input.id)!
  const updated = { ...current, status: input.status, updatedAt: new Date(current.updatedAt.getTime() + 1) }
  rows = rows.map((row) => row.id === input.id ? updated : row)
  return updated
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

async function until(assertion: () => void) {
  // Дефолтный лимит `vi.waitFor` — одна секунда. На нагруженной машине пять
  // колонок с 425 строками не успевают погасить `isFetching`, и тест краснел
  // без всякого дефекта в коде (замер: 624 с против 420 с на том же дереве).
  // Граница щедрая, но конечная: незакрытый запрос по-прежнему даёт красный.
  await vi.waitFor(
    async () => {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
      assertion()
    },
    { timeout: 30_000 },
  )
}

async function mount() {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<QueryClientProvider client={client}><TasksBoardPage /></QueryClientProvider>)
  })
  await until(() => expect(client.isFetching()).toBe(0))
}

function column(status: Status): HTMLElement {
  const title = Array.from(host.querySelectorAll<HTMLElement>("[data-slot='card-title']"))
    .find((node) => node.textContent?.startsWith(taskStatusLabels[status]))
  expect(title, `Нет колонки ${status}`).toBeTruthy()
  return title!.closest<HTMLElement>(".w-72")!
}

function total(status: Status): number {
  return Number(column(status).querySelector("[data-slot='card-title'] .ml-auto")!.textContent)
}

function pager(status: Status): HTMLElement {
  const found = column(status).querySelector<HTMLElement>(`nav[aria-label='Страницы: задач «${taskStatusLabels[status]}»']`)
  expect(found, `Нет пагинации ${status}`).toBeTruthy()
  return found!
}

function button(label: string, within: ParentNode = host): HTMLButtonElement {
  const found = Array.from(within.querySelectorAll<HTMLButtonElement>("button"))
    .find((node) => (node.getAttribute("aria-label") ?? node.textContent?.trim()) === label)
  expect(found, `Нет кнопки «${label}»`).toBeTruthy()
  return found!
}

async function click(node: HTMLElement) {
  await act(async () => { node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })) })
}

async function page(status: Status, direction = "Вперёд") {
  const target = button(direction, pager(status))
  expect(target.disabled).toBe(false)
  await click(target)
  await until(() => {
    expect(client.isFetching()).toBe(0)
    expect(host.textContent).not.toContain("Загрузка задач…")
  })
}

function lastInput(status: Status): PageInput {
  const calls = server.getAll.mock.calls.map(([input]) => input as PageInput)
  return calls.filter((input) => input.status === status).at(-1)!
}

function drop(id: string, target: string | null): DragEndEvent {
  // Geometry is browser-owned; dispatch the actual board callback for drop routing.
  return { active: { id }, over: target === null ? null : { id: target } } as DragEndEvent
}

async function key(node: EventTarget, code: string) {
  await act(async () => {
    node.dispatchEvent(new KeyboardEvent("keydown", { key: code === "Space" ? " " : code, code, bubbles: true, cancelable: true }))
  })
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.clearAllMocks()
  permissions.canWrite = true
  dnd.props = undefined
  failedStatus = null
  readGate = null
  readGateStatus = null
  rows = []
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } })
  server.getAll.mockImplementation(async (input: PageInput): Promise<TaskPage> => {
    if (readGate && (readGateStatus === null || readGateStatus === input.status)) await readGate
    if (input.status === failedStatus) throw new Error("503")
    const matches = rows.filter((row) => row.status === input.status)
    const limit = Math.min(input.take, LIST_PAGE_MAX)
    const offset = clampSkip(input.skip, limit, matches.length)
    return { items: matches.slice(offset, offset + limit), total: matches.length, limit, offset }
  })
  server.updateStatus.mockImplementation(async (input: StatusInput) => confirm(input))
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  host?.remove()
  client.clear()
  vi.restoreAllMocks()
})

describe("Task board: independent bounded pages and full totals", () => {
  it("reaches records beyond 200 in one column without moving the other four pages", async () => {
    seed({ TODO: 205, IN_PROGRESS: 61, REVIEW: 52, DONE: 53, CANCELLED: 54 })
    await mount()
    expect(server.getAll).toHaveBeenCalledTimes(5)
    for (const status of statuses) {
      expect(lastInput(status)).toEqual({ status, take: LIST_PAGE_DEFAULT, skip: 0 })
      expect(total(status)).toBe(rows.filter((row) => row.status === status).length)
      expect(button("Назад", pager(status)).disabled).toBe(true)
      expect(column(status).querySelectorAll("button[data-version]")).toHaveLength(LIST_PAGE_DEFAULT)
    }
    expect(host.textContent).toContain("открытых задач: 318")

    for (const skip of [50, 100, 150, 200]) {
      await page("TODO")
      expect(lastInput("TODO").skip).toBe(skip)
      for (const status of statuses.slice(1)) expect(lastInput(status).skip).toBe(0)
      expect(column("TODO").textContent).toContain(`TODO задача ${skip + 1}`)
      expect(total("TODO")).toBe(205)
      expect(host.textContent).toContain("открытых задач: 318")
    }
    expect(pager("TODO").textContent).toContain("201–205")
    expect(button("Вперёд", pager("TODO")).disabled).toBe(true)
    expect(button("Правка задачи TODO задача 205").dataset.version).toBe(rows[204].updatedAt.toISOString())

    for (const status of statuses.slice(1)) {
      await page(status)
      expect(lastInput(status).skip).toBe(50)
      expect(lastInput("TODO").skip).toBe(200)
      expect(column("TODO").textContent).toContain("TODO задача 205")
      expect(button("Вперёд", pager(status)).disabled).toBe(true)
    }
    expect(server.getAll.mock.calls.every(([input]) => (input as PageInput).take <= LIST_PAGE_MAX)).toBe(true)
  })

  it("uses the server-clamped offset after the last page shrinks", async () => {
    seed({ TODO: 201 })
    await mount()
    for (let i = 0; i < 4; i++) await page("TODO")
    seed({ TODO: 55 })
    await act(async () => { await client.invalidateQueries({ queryKey: ["tasks", "getAll"] }) })
    await until(() => expect(total("TODO")).toBe(55))
    expect(pager("TODO").textContent).toContain("51–55")
    expect(column("TODO").textContent).toContain("TODO задача 55")
    await page("TODO", "Назад")
    expect(lastInput("TODO").skip).toBe(0)
  })

  it("withholds counts while a column is loading instead of reporting a partial open total", async () => {
    seed({ TODO: 205, REVIEW: 2 })
    const gate = deferred<void>()
    readGate = gate.promise
    readGateStatus = "REVIEW"
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    await act(async () => { root!.render(<QueryClientProvider client={client}><TasksBoardPage /></QueryClientProvider>) })
    await until(() => expect(client.isFetching()).toBe(1))
    expect(host.textContent).toContain("Загрузка задач…")
    expect(host.textContent).not.toContain("открытых задач:")
    await act(async () => { readGate = null; gate.resolve() })
    await until(() => expect(host.textContent).toContain("открытых задач: 207"))
  })

  it.each(statuses)("shows a %s query error, not zero/partial totals, and retries", async (status) => {
    seed({ TODO: 3, REVIEW: 2 })
    failedStatus = status
    await mount()
    expect(host.querySelector("[role='alert']")?.textContent).toContain("Не удалось загрузить задачи")
    expect(host.textContent).not.toContain("открытых задач:")
    expect(host.textContent).not.toContain("Перетащите задачу сюда")
    failedStatus = null
    await click(button("Повторить"))
    await until(() => expect(host.textContent).toContain("открытых задач: 5"))
    expect(host.querySelector("[role='alert']")).toBeNull()
  })

  it("does not disguise a failed refetch with cached counts", async () => {
    seed({ TODO: 3, REVIEW: 2 })
    await mount()
    failedStatus = "REVIEW"
    await act(async () => { await client.invalidateQueries({ queryKey: ["tasks", "getAll"] }) })
    await until(() => expect(host.querySelector("[role='alert']")).not.toBeNull())
    expect(host.textContent).not.toContain("открытых задач:")
    expect(client.getQueryData(["tasks", "getAll", { status: "REVIEW", take: 50, skip: 0 }])).toBeDefined()
  })
})

describe("Task board: confirmed status changes and existing drag controls", () => {
  it("moves a later-page task to a loaded card's column, blocking duplicates through refetch", async () => {
    seed({ TODO: 51, REVIEW: 1, DONE: 1 })
    await mount()
    await page("TODO")
    const mutation = deferred<Task>()
    server.updateStatus.mockReturnValueOnce(mutation.promise)
    const sourceKey = ["tasks", "getAll", { status: "TODO", take: 50, skip: 50 }]
    const sourceBefore = client.getQueryData(sourceKey)
    const setData = vi.spyOn(client, "setQueryData")
    const handler = dnd.props!.onDragEnd!
    await act(async () => {
      handler(drop("TODO-51", "REVIEW-1"))
      handler(drop("TODO-51", "DONE"))
    })
    await until(() => expect(host.textContent).toContain("Сохранение статуса…"))
    expect(server.updateStatus).toHaveBeenCalledTimes(1)
    expect(server.updateStatus).toHaveBeenCalledWith({ id: "TODO-51", status: "REVIEW" })
    expect(client.getQueryData(sourceKey)).toEqual(sourceBefore)
    expect(total("TODO")).toBe(51)
    expect(total("REVIEW")).toBe(1)
    expect(host.querySelector("button[aria-label^='Перетащить']")).toBeNull()

    const refresh = deferred<void>()
    readGate = refresh.promise
    await act(async () => { mutation.resolve(confirm({ id: "TODO-51", status: "REVIEW" })) })
    await until(() => expect(server.invalidate).toHaveBeenCalledWith("tasks.getAll"))
    await act(async () => { dnd.props!.onDragEnd!(drop("TODO-51", "DONE")) })
    expect(server.updateStatus).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain("Сохранение статуса…")
    expect(setData).not.toHaveBeenCalled()
    const earlier = client.getQueryCache().find({ queryKey: ["tasks", "getAll", { status: "TODO", take: 50, skip: 0 }], exact: true })
    expect(earlier?.state.isInvalidated).toBe(true)

    await act(async () => { readGate = null; refresh.resolve() })
    await until(() => {
      expect(host.textContent).not.toContain("Сохранение статуса…")
      expect(total("TODO")).toBe(50)
      expect(total("REVIEW")).toBe(2)
    })
    expect(column("TODO").textContent).not.toContain("TODO задача 51")
    expect(column("REVIEW").textContent).toContain("TODO задача 51")
    expect(button("Правка задачи TODO задача 51").dataset.version).toBe("2026-12-01T11:00:00.001Z")
    for (const name of ["tasks.getAll", "analytics.getTaskWidgets", "analytics.getSummary", "deals.getById", "projects.getById"]) {
      expect(server.invalidate).toHaveBeenCalledWith(name)
    }
    expect(toasts.success).toHaveBeenCalledWith("Статус задачи обновлён")
    // The server clamped TODO to offset zero; a cached earlier page was not patched by hand.
    expect(column("TODO").textContent).toContain("TODO задача 1")
  })

  it("reports mutation failure, keeps the original pages/counts, and permits a later retry", async () => {
    seed({ TODO: 2, DONE: 1 })
    await mount()
    server.updateStatus.mockRejectedValueOnce(new Error("Не удалось сохранить статус"))
    await act(async () => { dnd.props!.onDragEnd!(drop("TODO-1", "DONE")) })
    await until(() => {
      expect(toasts.error).toHaveBeenCalledWith("Не удалось сохранить статус")
      expect(client.isMutating()).toBe(0)
      expect(host.textContent).not.toContain("Сохранение статуса…")
    })
    expect(total("TODO")).toBe(2)
    expect(total("DONE")).toBe(1)
    expect(column("TODO").textContent).toContain("TODO задача 1")
    expect(toasts.success).not.toHaveBeenCalled()
    await act(async () => { dnd.props!.onDragEnd!(drop("TODO-1", "DONE")) })
    await until(() => expect(total("DONE")).toBe(2))
    expect(server.updateStatus).toHaveBeenCalledTimes(2)
    expect(host.textContent).toContain("открытых задач: 1")
  })

  it("ignores same-column, missing-target and stale task drops", async () => {
    seed({ TODO: 2 })
    await mount()
    await act(async () => {
      for (const event of [drop("TODO-1", "TODO"), drop("TODO-1", "TODO-2"), drop("TODO-1", null), drop("missing", "DONE")]) {
        dnd.props!.onDragEnd!(event)
      }
    })
    expect(server.updateStatus).not.toHaveBeenCalled()
  })

  it("keeps both sensors and real keyboard pickup/cancel with Russian instructions", async () => {
    seed({ TODO: 1 })
    await mount()
    expect(dnd.props!.sensors?.map((sensor) => sensor.sensor)).toEqual([PointerSensor, KeyboardSensor])
    expect(dnd.props!.sensors?.[0].options).toMatchObject({ activationConstraint: { distance: 5 } })
    expect(dnd.props!.accessibility?.screenReaderInstructions?.draggable).toContain("Нажмите пробел")
    const handle = button("Перетащить задачу «TODO задача 1»")
    handle.focus()
    await key(handle, "Space")
    await until(() => expect(dnd.started).toHaveBeenCalledTimes(1))
    expect(document.body.textContent).toContain("Взята задача «TODO задача 1»")
    await key(document, "Escape")
    await until(() => {
      expect(dnd.cancelled).toHaveBeenCalledTimes(1)
      expect(Array.from(host.querySelectorAll(".text-sm.font-medium")).filter((node) => node.textContent === "TODO задача 1")).toHaveLength(1)
    })
    expect(server.updateStatus).not.toHaveBeenCalled()
    expect(host.querySelectorAll("button[data-version]")).toHaveLength(1)
  })

  it("keeps VIEWER read-only while allowing pagination, even if a drag callback is invoked", async () => {
    seed({ TODO: 51 })
    permissions.canWrite = false
    await mount()
    await page("TODO")
    expect(column("TODO").textContent).toContain("TODO задача 51")
    expect(host.querySelector("button[aria-label^='Перетащить']")).toBeNull()
    expect(host.querySelector("button[data-version]")).toBeNull()
    await act(async () => {
      dnd.props!.onDragStart!({ active: { id: "TODO-51" } } as DragStartEvent)
      dnd.props!.onDragEnd!(drop("TODO-51", "DONE"))
    })
    expect(server.updateStatus).not.toHaveBeenCalled()
    expect(total("TODO")).toBe(51)
  })
})

describe("Task board: исполнитель на карточке (волна F)", () => {
  it("показывает имя исполнителя рядом со сроком", async () => {
    seed({ TODO: 1 })
    rows = rows.map((row) => ({
      ...row,
      assigneeId: "u-1",
      assignee: { id: "u-1", name: "Иван Петров" },
    }))
    await mount()
    expect(host.textContent).toContain("Иван Петров")
  })

  it("не печатает пустую строку исполнителя, когда задачи не назначены", async () => {
    seed({ TODO: 1 })
    await mount()
    expect(host.textContent).toContain("TODO задача 1")
    expect(host.querySelectorAll("[aria-hidden='true'].lucide-user-round")).toHaveLength(0)
  })
})
