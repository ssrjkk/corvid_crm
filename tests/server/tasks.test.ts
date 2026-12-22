import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { prisma } from "@/lib/prisma"
import { makeCaller, resetDb, seedAuthor, seedStages } from "../helpers"

let dealId: string

beforeAll(async () => {
  await resetDb()
  await seedAuthor()
  await seedStages()
  const admin = makeCaller("ADMIN")
  const deal = await admin.deals.create({ title: "Сделка с задачами" })
  dealId = deal.id
})

afterEach(() => {
  vi.useRealTimers()
})

describe("tasks.create + updateStatus", () => {
  it("задача привязывается к сделке; DONE фиксирует completedAt", async () => {
    const caller = makeCaller("ADMIN")
    const task = await caller.tasks.create({
      title: "Собрать требования",
      priority: "HIGH",
      dealId,
    })
    expect(task.status).toBe("TODO")
    expect(task.completedAt).toBeNull()

    const done = await caller.tasks.updateStatus({ id: task.id, status: "DONE" })
    expect(done.status).toBe("DONE")
    expect(done.completedAt).not.toBeNull()

    const reopened = await caller.tasks.updateStatus({ id: task.id, status: "IN_PROGRESS" })
    expect(reopened.completedAt).toBeNull()
  })

  it("задача с дедлайном сохраняет дату", async () => {
    const caller = makeCaller("ADMIN")
    const due = "2026-12-01"
    const task = await caller.tasks.create({
      title: "Со сроком",
      dueDate: due,
      dealId,
    })
    expect(task.dueDate).toBeTruthy()
    expect(new Date(task.dueDate as unknown as string).toISOString()).toContain("2026-12")
  })
})

describe("tasks.getAll", () => {
  it("возвращает задачи со сделками", async () => {
    const caller = makeCaller("VIEWER")
    const page = await caller.tasks.getAll()
    expect(page.items.length).toBeGreaterThan(0)
    const withDeal = page.items.find((t) => t.dealId === dealId)
    expect(withDeal).toBeDefined()
  })
})

/**
 * Контракт карточки правки задачи (components/task-editor.tsx) — единственного
 * потребителя tasks.update.update-инпут намеренно трёхзначный: undefined = «не
 * трогать», null = «отвязать/очистить», значение = «поставить». Без этого поля,
 * которые редактор не присылает, молча обнулились бы.
 */
describe("tasks.update", () => {
  it("правит поля и очищает описание через null", async () => {
    const caller = makeCaller("ADMIN")
    const task = await caller.tasks.create({
      title: "Черновик",
      description: "Первый вариант",
      dueDate: "2026-12-01",
      dealId,
    })
    expect(task.description).toBe("Первый вариант")

    const renamed = await caller.tasks.update({
      id: task.id,
      expectedUpdatedAt: task.updatedAt,
      title: "Чистовик",
      description: null,
      dueDate: null,
      priority: "URGENT",
    })
    expect(renamed.title).toBe("Чистовик")
    expect(renamed.description).toBeNull()
    expect(renamed.dueDate).toBeNull()
    expect(renamed.priority).toBe("URGENT")
  })

  it("статус через update синхронен с completedAt", async () => {
    const caller = makeCaller("ADMIN")
    const task = await caller.tasks.create({ title: "Готовится к закрытию", dealId })
    expect(task.completedAt).toBeNull()

    const done = await caller.tasks.update({
      id: task.id, expectedUpdatedAt: task.updatedAt, status: "DONE",
    })
    expect(done.completedAt).toBeInstanceOf(Date)

    // Обратный ход: снимание статуса обязано снять и отметку выполнения,
    // иначе дашборд считает задачу закрытой при статусе «В работе».
    const reopened = await caller.tasks.update({
      id: task.id, expectedUpdatedAt: done.updatedAt, status: "IN_PROGRESS",
    })
    expect(reopened.status).toBe("IN_PROGRESS")
    expect(reopened.completedAt).toBeNull()
  })

  it("перевыпускает задачу между сделкой и проектом; undefined не отвязывает", async () => {
    const caller = makeCaller("ADMIN")
    const other = await caller.deals.create({ title: "Другая сделка" })
    const project = await caller.projects.create({ name: "Проект правки", dealId: other.id })
    const task = await caller.tasks.create({ title: "Переносимая", dealId })

    // Редактор открылся и отправил только заголовок — привязки обязаны остаться.
    const untouched = await caller.tasks.update({
      id: task.id, expectedUpdatedAt: task.updatedAt, title: "Переносимая 2",
    })
    expect(untouched.dealId).toBe(dealId)
    expect(untouched.projectId).toBeNull()

    const moved = await caller.tasks.update({
      id: task.id,
      expectedUpdatedAt: untouched.updatedAt,
      dealId: other.id,
      projectId: project.id,
    })
    expect(moved.dealId).toBe(other.id)
    expect(moved.projectId).toBe(project.id)

    const unlinked = await caller.tasks.update({
      id: task.id, expectedUpdatedAt: moved.updatedAt, dealId: null, projectId: null,
    })
    expect(unlinked.dealId).toBeNull()
    expect(unlinked.projectId).toBeNull()
  })

  it("VIEWER не может править задачу", async () => {
    const admin = makeCaller("ADMIN")
    const viewer = makeCaller("VIEWER")
    const task = await admin.tasks.create({ title: "Только для чтения", dealId })
    await expect(viewer.tasks.update({
      id: task.id, expectedUpdatedAt: task.updatedAt, title: "Хаос",
    })).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
  })
})

describe("tasks: optimistic concurrency", () => {
  it.each([undefined, null, "2026-12-01T00:00:00.000Z"])("requires a Date version, not %j", async (version) => {
    const caller = makeCaller("ADMIN")
    const task = await caller.tasks.create({ title: "Без версии не менять", dealId })
    await expect(caller.tasks.update({
      id: task.id,
      expectedUpdatedAt: version as unknown as Date,
      title: "Не должно сохраниться",
    })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    expect(await prisma.task.findUnique({ where: { id: task.id } })).toEqual(task)
  })

  it("returns NOT_FOUND for a missing task on both write paths", async () => {
    const caller = makeCaller("ADMIN")
    await expect(caller.tasks.update({
      id: "missing-task", expectedUpdatedAt: new Date(), title: "Нет задачи",
    })).rejects.toMatchObject({ code: "NOT_FOUND" })
    await expect(caller.tasks.updateStatus({
      id: "missing-task", status: "DONE",
    })).rejects.toMatchObject({ code: "NOT_FOUND" })
  })

  it("rejects a stale full form after a quick status change without losing any fields", async () => {
    const caller = makeCaller("ADMIN")
    const deal = await caller.deals.create({ title: "Связи устаревшей формы" })
    const project = await caller.projects.create({ name: "Сохранить проект", dealId: deal.id })
    const task = await caller.tasks.create({
      title: "Исходный заголовок",
      description: "Сохранить описание",
      dueDate: "2026-12-01",
      priority: "HIGH",
      dealId: deal.id,
      projectId: project.id,
    })
    const done = await caller.tasks.updateStatus({ id: task.id, status: "DONE" })
    expect(done.updatedAt.getTime()).toBeGreaterThan(task.updatedAt.getTime())
    expect(done.completedAt).toBeInstanceOf(Date)

    await expect(caller.tasks.update({
      id: task.id,
      expectedUpdatedAt: task.updatedAt,
      title: "Правка из старой вкладки",
      description: null,
      dueDate: null,
      priority: "LOW",
      status: task.status,
      dealId: null,
      projectId: null,
      assigneeId: null,
    })).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringMatching(/Задача.*изменена/) })
    expect(await prisma.task.findUnique({ where: { id: task.id } })).toEqual(done)
  })

  it("accepts exactly one of two simultaneous edits of the same version", async () => {
    const caller = makeCaller("ADMIN")
    const task = await caller.tasks.create({ title: "Общая версия", dealId })
    const results = await Promise.allSettled([
      caller.tasks.update({
        id: task.id, expectedUpdatedAt: task.updatedAt,
        title: "Первый редактор", description: "Первая правка", priority: "HIGH",
      }),
      caller.tasks.update({
        id: task.id, expectedUpdatedAt: task.updatedAt,
        title: "Второй редактор", description: "Вторая правка", priority: "LOW",
      }),
    ])
    const accepted = results.filter((result) => result.status === "fulfilled")
    const rejected = results.filter((result) => result.status === "rejected")
    expect(accepted).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(rejected[0].reason).toMatchObject({
      code: "CONFLICT", message: expect.stringMatching(/Задача.*изменена/),
    })
    const saved = await prisma.task.findUniqueOrThrow({ where: { id: task.id } })
    expect(saved).toEqual(accepted[0].value)
    expect(saved.updatedAt.getTime()).toBeGreaterThan(task.updatedAt.getTime())
  })

  it.each([0, -1000])("advances every version with a frozen clock offset by %i ms", async (offset) => {
    const caller = makeCaller("ADMIN")
    const task = await caller.tasks.create({ title: "Быстрые изменения", dealId })
    const initial = task.updatedAt.getTime()
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(initial + offset)

    const first = await caller.tasks.update({
      id: task.id, expectedUpdatedAt: task.updatedAt, title: "Первая правка",
    })
    const done = await caller.tasks.updateStatus({ id: task.id, status: "DONE" })
    const second = await caller.tasks.update({
      id: task.id, expectedUpdatedAt: done.updatedAt, title: "Вторая правка", status: "DONE",
    })
    const reopened = await caller.tasks.updateStatus({ id: task.id, status: "REVIEW" })
    expect([first, done, second, reopened].map((row) => row.updatedAt.getTime())).toEqual([
      initial + 1, initial + 2, initial + 3, initial + 4,
    ])
    expect(second.completedAt).toEqual(done.completedAt)
    expect(reopened.completedAt).toBeNull()
    expect(Date.now()).toBe(initial + offset)
    await expect(caller.tasks.update({
      id: task.id, expectedUpdatedAt: second.updatedAt, title: "Устарело за миллисекунду",
    })).rejects.toMatchObject({ code: "CONFLICT" })
    expect(await prisma.task.findUnique({ where: { id: task.id } })).toEqual(reopened)
  })

  it("keeps the original completion date on repeated DONE through either endpoint", async () => {
    const caller = makeCaller("ADMIN")
    const task = await caller.tasks.create({ title: "Не менять дату выполнения", dealId })
    const initial = task.updatedAt.getTime()
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(initial + 1000)
    const done = await caller.tasks.updateStatus({ id: task.id, status: "DONE" })
    expect(done.completedAt).toEqual(new Date(initial + 1000))

    vi.setSystemTime(initial + 2000)
    const repeated = await caller.tasks.updateStatus({ id: task.id, status: "DONE" })
    expect(repeated.completedAt).toEqual(done.completedAt)
    expect(repeated.updatedAt.getTime()).toBeGreaterThan(done.updatedAt.getTime())

    vi.setSystemTime(initial + 3000)
    const edited = await caller.tasks.update({
      id: task.id, expectedUpdatedAt: repeated.updatedAt, status: "DONE", title: "Только заголовок",
    })
    expect(edited.completedAt).toEqual(done.completedAt)
    expect(edited.updatedAt.getTime()).toBeGreaterThan(repeated.updatedAt.getTime())
    const partial = await caller.tasks.update({
      id: task.id, expectedUpdatedAt: edited.updatedAt, description: "Без статуса",
    })
    expect(partial.completedAt).toEqual(done.completedAt)

    const reopened = await caller.tasks.update({
      id: task.id, expectedUpdatedAt: partial.updatedAt, status: "TODO",
    })
    expect(reopened.completedAt).toBeNull()
    vi.setSystemTime(initial + 4000)
    const completedAgain = await caller.tasks.update({
      id: task.id, expectedUpdatedAt: reopened.updatedAt, status: "DONE",
    })
    expect(completedAgain.completedAt).toEqual(new Date(initial + 4000))
  })
})

describe("tasks.delete", () => {
  it("ADMIN удаляет, VIEWER получает FORBIDDEN", async () => {
    const admin = makeCaller("ADMIN")
    const viewer = makeCaller("VIEWER")
    const guarded = await admin.tasks.create({ title: "Не удалить чужими руками", dealId })
    await expect(viewer.tasks.delete({ id: guarded.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    expect(
      await viewer.tasks.getAll().then((page) => page.items.some((t) => t.id === guarded.id)),
    ).toBe(true)

    const doomed = await admin.tasks.create({ title: "Удаляемая", dealId })
    await admin.tasks.delete({ id: doomed.id })
    expect(
      await admin.tasks.getAll().then((page) => page.items.some((t) => t.id === doomed.id)),
    ).toBe(false)
  })
})
