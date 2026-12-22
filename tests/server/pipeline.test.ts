import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { prisma } from "@/lib/prisma"
import { trpcToastMessage } from "@/server/error-format"
import { makeCaller, resetDb, seedAuthor, seedStages } from "../helpers"
import { STAGES_MAX, BOARD_DEAL_LIMIT } from "@/lib/list-limits"

beforeAll(async () => {
  await resetDb()
  await seedAuthor()
  await seedStages()
})

describe("pipeline: управление этапами", () => {
  it("createStage добавляет этап с переданным order", async () => {
    const admin = makeCaller("ADMIN")
    const existing = await admin.pipeline.getStages()
    const stage = await admin.pipeline.createStage({
      name: "Оплата",
      color: "#a78bfa",
      order: existing.length,
    })
    const list = await admin.pipeline.getStages()
    expect(list[list.length - 1].name).toBe("Оплата")
    expect(list[list.length - 1].id).toBe(stage.id)
  })

  it("updateStage меняет имя и цвет", async () => {
    const admin = makeCaller("ADMIN")
    const list = await admin.pipeline.getStages()
    const target = list[0]
    const updated = await admin.pipeline.updateStage({
      id: target.id,
      name: "Входящая заявка",
      color: "#22d3ee",
    })
    expect(updated.name).toBe("Входящая заявка")
    expect(updated.color).toBe("#22d3ee")
  })

  it("reorderStages переставляет порядок", async () => {
    const admin = makeCaller("ADMIN")
    const list = await admin.pipeline.getStages()
    const ids = list.map((s) => s.id)
    ;[ids[0], ids[1]] = [ids[1], ids[0]]
    const reordered = await admin.pipeline.reorderStages({ ids })
    expect(reordered[0].id).toBe(ids[0])
    expect(reordered[1].id).toBe(ids[1])
  })

  it("нельзя удалить этап со сделками, пустой — можно", async () => {
    const admin = makeCaller("ADMIN")
    const deal = await admin.deals.create({ title: "Занятый этап" })
    const busyId = deal.stageId as string
    const busyError = await admin.pipeline
      .deleteStage({ id: busyId })
      .catch((error: unknown) => error)
    expect(busyError).toMatchObject({ code: "CONFLICT" })
    // V38: русский текст ожидаемой ошибки доходит до тоста, а не подменяется
    // общим «Внутренняя ошибка сервера» (plain Error раньше давал именно это).
    expect(trpcToastMessage(busyError as { code: string; message: string })).toMatch(/сделок/)

    const empty = await admin.pipeline.createStage({ name: "Пустой" })
    const removed = await admin.pipeline.deleteStage({ id: empty.id })
    expect(removed.id).toBe(empty.id)
    // «Удалилось» проверяется списком: этап, переживший delete, показал бы себя
    // на доске, а тест остался бы зелёным.
    const afterDelete = await admin.pipeline.getStages()
    expect(afterDelete.some((stage) => stage.id === empty.id)).toBe(false)
    // Устаревшая вкладка: этап уже удалён → понятный NOT_FOUND, не INTERNAL.
    await expect(admin.pipeline.deleteStage({ id: empty.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    })
  })

  it("VIEWER не может управлять этапами", async () => {
    const viewer = makeCaller("VIEWER")
    await expect(viewer.pipeline.createStage({ name: "X" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
  })

  it("дубликат имени этапа отклоняется понятным CONFLICT", async () => {
    const admin = makeCaller("ADMIN")
    const error = await admin.pipeline
      .createStage({ name: "Оплата" })
      .catch((error: unknown) => error)
    expect(error).toMatchObject({ code: "CONFLICT" })
    expect(trpcToastMessage(error as { code: string; message: string })).toMatch(/названием/)

    // Регистр не делает этап новым: «оплата» — тот же этап.
    await expect(
      admin.pipeline.createStage({ name: "оплата" })
    ).rejects.toMatchObject({ code: "CONFLICT" })
  })

  it("reorderStages неполного/устаревшего списка отклоняется", async () => {
    const admin = makeCaller("ADMIN")
    const list = await admin.pipeline.getStages()
    await expect(
      admin.pipeline.reorderStages({ ids: list.slice(0, -1).map((stage) => stage.id) })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(
      admin.pipeline.reorderStages({ ids: [list[0].id, list[0].id, ...list.slice(1).map((s) => s.id)] })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })
  })

  it("статус сделки определяется типом этапа, а не его именем", async () => {
    const admin = makeCaller("ADMIN")
    const wonStages = (await admin.pipeline.getStages()).filter((s) => s.kind === "WON")
    // Ровно один WON: при двух `find` брал бы первый из них, и проверка «тип
    // этапа задаёт статус» зависела бы от порядка строк, а не от контракта сида.
    expect(wonStages).toHaveLength(1)
    const won = wonStages[0]
    // Переименовываем успешный этап — WON не должен потеряться.
    await admin.pipeline.updateStage({ id: won.id, name: "Успешно закрыта" })
    const deal = await admin.deals.create({ title: "Проверка типа этапа" })
    const moved = await admin.deals.updateStage({ id: deal.id, stageId: won.id })
    expect(moved.status).toBe("WON")
    expect(moved.closedAt).not.toBeNull()
  })

  it("смена типа этапа приводит статусы стоящих на нём сделок", async () => {    const admin = makeCaller("ADMIN")
    const stage = await admin.pipeline.createStage({ name: "Этап под смену типа" })
    const deal = await admin.deals.create({ title: "Сделка на смене типа", stageId: stage.id })
    expect(deal.status).toBe("OPEN")

    await admin.pipeline.updateStage({ id: stage.id, kind: "WON" })
    let loaded = await admin.deals.getById({ id: deal.id })
    expect(loaded?.status).toBe("WON")
    expect(loaded?.closedAt).not.toBeNull()

    await admin.pipeline.updateStage({ id: stage.id, kind: "OPEN" })
    loaded = await admin.deals.getById({ id: deal.id })
    expect(loaded?.status).toBe("OPEN")
    expect(loaded?.closedAt).toBeNull()
  })
})

describe("pipeline: потолок и порядок", () => {
  beforeEach(async () => {
    await resetDb()
    await seedAuthor()
  })

  it("createStage отклоняется на потолке, а не подрезает доску", async () => {
    await prisma.pipelineStage.createMany({
      data: Array.from({ length: STAGES_MAX }, (_, i) => ({
        name: `Этап ${i + 1}`,
        order: i,
        color: "#7c5cff",
      })),
    })
    await expect(
      makeCaller("ADMIN").pipeline.createStage({ name: "Лишний", color: "#7c5cff" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })
    expect(await prisma.pipelineStage.count()).toBe(STAGES_MAX)
  })

  it("getStages детерминирован при равном order", async () => {
    const admin = makeCaller("ADMIN")
    const first = await admin.pipeline.createStage({ name: "Первый", color: "#111111", order: 7 })
    const second = await admin.pipeline.createStage({ name: "Второй", color: "#222222", order: 7 })
    const list = await admin.pipeline.getStages()
    expect(list.map((stage) => stage.id)).toEqual(
      [first.id, second.id].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    )
  })

  it("доска ограничивает сделки этапа, но отдаёт полное число", async () => {
    const admin = makeCaller("ADMIN")
    const stage = await admin.pipeline.createStage({ name: "Большой этап", color: "#7c5cff" })
    // На одну больше потолка и одна посторонняя сделка на другом этапе.
    const other = await admin.pipeline.createStage({ name: "Другой этап", color: "#22d3ee" })
    await prisma.deal.createMany({
      data: Array.from({ length: BOARD_DEAL_LIMIT + 1 }, (_, i) => ({
        title: `Сделка ${i}`,
        stageId: stage.id,
      })),
    })
    await prisma.deal.create({ data: { title: "Чужая", stageId: other.id } })

    const board = await admin.pipeline.getStages()
    const column = board.find((row) => row.id === stage.id)!
    expect(column.deals).toHaveLength(BOARD_DEAL_LIMIT)
    expect(column.dealCount).toBe(BOARD_DEAL_LIMIT + 1)
    expect(board.find((row) => row.id === other.id)!.dealCount).toBe(1)
  })
})

describe("pipeline: transactional invariants", () => {
  beforeEach(async () => {
    await resetDb()
    await seedAuthor()
  })

  it.each(["create", "update", "delete", "reorder", "init"] as const)("%s uses transaction reads and writes", async (method) => {
    const caller = makeCaller()
    const stages = method === "init" ? [] : await seedStages()
    const block = () => { throw new Error("global client used") }
    const guards = [
      vi.spyOn(prisma.pipelineStage, "findMany").mockImplementation(block),
      vi.spyOn(prisma.pipelineStage, "findUnique").mockImplementation(block),
      vi.spyOn(prisma.pipelineStage, "count").mockImplementation(block),
      vi.spyOn(prisma.pipelineStage, "create").mockImplementation(block),
      vi.spyOn(prisma.pipelineStage, "createMany").mockImplementation(block),
      vi.spyOn(prisma.pipelineStage, "update").mockImplementation(block),
      vi.spyOn(prisma.pipelineStage, "delete").mockImplementation(block),
      vi.spyOn(prisma.deal, "count").mockImplementation(block),
      vi.spyOn(prisma.deal, "findMany").mockImplementation(block),
      vi.spyOn(prisma.deal, "updateMany").mockImplementation(block),
    ]
    try {
      if (method === "create") await caller.pipeline.createStage({ name: "Транзакционный" })
      if (method === "update") await caller.pipeline.updateStage({ id: stages[0].id, name: "Обновлённый", kind: "WON" })
      if (method === "delete") await caller.pipeline.deleteStage({ id: stages[0].id })
      if (method === "reorder") {
        const ids = stages.map((stage) => stage.id).reverse()
        expect((await caller.pipeline.reorderStages({ ids })).map((stage) => stage.id)).toEqual(ids)
      }
      if (method === "init") expect(await caller.pipeline.initDefault()).toEqual({ created: 5 })
      for (const guard of guards) expect(guard).not.toHaveBeenCalled()
    } finally {
      for (const guard of guards) guard.mockRestore()
    }
    expect(await prisma.pipelineStage.count()).toBe(method === "create" ? 6 : method === "delete" ? 4 : 5)
  })

  it("initDefault does not alter a nonempty pipeline", async () => {
    await seedStages()
    const before = await prisma.pipelineStage.findMany()
    expect(await makeCaller().pipeline.initDefault()).toEqual({ created: 0 })
    expect(await prisma.pipelineStage.findMany()).toEqual(before)
  })

  it("nonempty deletion preserves both stage and deal", async () => {
    const stages = await seedStages()
    const deal = await makeCaller().deals.create({ title: "Занято", stageId: stages[0].id })
    await expect(makeCaller().pipeline.deleteStage({ id: stages[0].id })).rejects.toMatchObject({ code: "CONFLICT" })
    expect(await prisma.pipelineStage.findUnique({ where: { id: stages[0].id } })).toEqual(stages[0])
    expect(await prisma.deal.findUnique({ where: { id: deal.id } })).toMatchObject({ stageId: stages[0].id })
  })

  it("bulk kind changes advance per-row versions across batches with a frozen clock", async () => {
    const caller = makeCaller()
    const stage = await caller.pipeline.createStage({ name: "Версии пакета" })
    const now = new Date("2026-12-01T12:00:00.000Z").getTime()
    const oldClosedAt = new Date("2001-02-03T04:05:06.000Z")
    await prisma.deal.createMany({
      data: Array.from({ length: 201 }, (_, index) => ({
        id: `version-batch-${String(index).padStart(3, "0")}`,
        title: `Пакет ${index}`, stageId: stage.id, status: "OPEN" as const,
        updatedAt: new Date(now + (index % 2 === 0 ? index : -1000)),
      })),
    })
    const alreadyWon = await prisma.deal.create({ data: {
      title: "Уже закрыта", stageId: stage.id, status: "WON", closedAt: oldClosedAt,
      updatedAt: new Date(now + 1000),
    } })
    const outside = await prisma.deal.create({ data: { title: "Другой этап", updatedAt: new Date(now + 500) } })
    const field = await caller.customFields.create({ entityType: "DEAL", label: "Пакетное поле", type: "TEXT" })
    const editedId = "version-batch-000"
    await prisma.dealFieldValue.create({ data: { dealId: editedId, fieldId: field.id, value: "Не удалять" } })
    const initial = await prisma.deal.findMany({ where: { stageId: stage.id }, orderBy: { id: "asc" } })
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(now)
    try {
      await caller.pipeline.updateStage({ id: stage.id, kind: "WON" })
      const won = await prisma.deal.findMany({ where: { stageId: stage.id }, orderBy: { id: "asc" } })
      expect(won).toHaveLength(202)
      for (const [index, deal] of won.entries()) {
        if (deal.id === alreadyWon.id) expect(deal).toEqual(alreadyWon)
        else expect(deal).toEqual({
          ...initial[index], status: "WON", closedAt: new Date(now),
          updatedAt: new Date(Math.max(now, initial[index].updatedAt.getTime() + 1)),
        })
      }
      const before = await caller.deals.getById({ id: editedId })
      expect(before?.customFields).toHaveLength(1)
      await expect(caller.deals.update({
        id: editedId, expectedUpdatedAt: initial.find((deal) => deal.id === editedId)!.updatedAt,
        title: "Устаревшая форма", stageId: stage.id, fields: [],
      })).rejects.toMatchObject({ code: "CONFLICT" })
      expect(await caller.deals.getById({ id: editedId })).toEqual(before)

      await caller.pipeline.updateStage({ id: stage.id, kind: "OPEN" })
      const reopened = await prisma.deal.findMany({ where: { stageId: stage.id }, orderBy: { id: "asc" } })
      for (const [index, deal] of reopened.entries()) {
        expect(deal).toEqual({
          ...won[index], status: "OPEN", closedAt: null,
          updatedAt: new Date(Math.max(now, won[index].updatedAt.getTime() + 1)),
        })
      }
      expect(await prisma.deal.findUnique({ where: { id: outside.id } })).toEqual(outside)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(["OPEN", "WON", "LOST"] as const)("bulk kind change to %s respects each deal closure", async (kind) => {
    const stage = await prisma.pipelineStage.create({ data: { name: "Пакетный", kind: kind === "OPEN" ? "WON" : "OPEN" } })
    const oldClosedAt = new Date("2001-02-03T04:05:06.000Z")
    for (const status of ["OPEN", "WON", "LOST"] as const) {
      await prisma.deal.create({ data: { title: status, stageId: stage.id, status, closedAt: oldClosedAt } })
    }
    const started = Date.now()
    await makeCaller().pipeline.updateStage({ id: stage.id, kind })
    const deals = await prisma.deal.findMany({ where: { stageId: stage.id } })
    expect(deals).toHaveLength(3)
    for (const deal of deals) {
      expect(deal.status).toBe(kind)
      if (kind === "OPEN") expect(deal.closedAt).toBeNull()
      else if (deal.title === kind) expect(deal.closedAt).toEqual(oldClosedAt)
      else expect(deal.closedAt!.getTime()).toBeGreaterThanOrEqual(started)
    }
    const before = await prisma.deal.findMany({ where: { stageId: stage.id } })
    await makeCaller().pipeline.updateStage({ id: stage.id, name: "Пакетный переименован", kind })
    expect(await prisma.deal.findMany({ where: { stageId: stage.id } })).toEqual(before)
  })
})

describe("deals.tags", () => {
  it("теги сохраняются и обновляются", async () => {
    const admin = makeCaller("ADMIN")
    const deal = await admin.deals.create({ title: "С тегами", tags: "срочно, крупный" })
    expect(deal.tags).toBe("срочно, крупный")

    const updated = await admin.deals.update({ id: deal.id, expectedUpdatedAt: deal.updatedAt, tags: "vip" })
    expect(updated.tags).toBe("vip")
  })
})

describe("pipeline: имя этапа как ограничение базы", () => {
  // Волна B: проверка в роутере читает список этапов до вставки, поэтому два
  // параллельных createStage проходили оба и воронка получала два «Договора».
  // Теперь дубль упирается в PipelineStage_name_key.
  it("параллельные createStage: один проходит, второй CONFLICT, строка одна", async () => {
    const admin = makeCaller("ADMIN")
    const settled = await Promise.allSettled([
      admin.pipeline.createStage({ name: "Квалификация" }),
      admin.pipeline.createStage({ name: "Квалификация" }),
    ])
    const outcomes = settled.map((r) =>
      r.status === "fulfilled" ? "OK" : ((r.reason as { code?: string }).code ?? "?"),
    )
    expect(outcomes.filter((o) => o === "OK"), `исходы: ${outcomes}`).toEqual(["OK"])
    expect(outcomes.filter((o) => o === "CONFLICT"), `исходы: ${outcomes}`).toEqual(["CONFLICT"])
    expect(await prisma.pipelineStage.count({ where: { name: "Квалификация" } })).toBe(1)
  })

  it("конфликт даёт то же русское сообщение, что и последовательный дубль", async () => {
    const admin = makeCaller("ADMIN")
    const error = await admin.pipeline
      .createStage({ name: "Квалификация" })
      .then(() => null, (e: Error) => e)
    expect(error).not.toBeNull()
    expect(error?.message).toBe("Этап с таким названием уже есть")
    expect(trpcToastMessage(error ?? undefined)).toBe("Этап с таким названием уже есть")
  })

  it("прямая вставка дубликата мимо роутера упирается в индекс (P2002)", async () => {
    await prisma.pipelineStage.create({ data: { name: "Двойник" } })
    await expect(prisma.pipelineStage.create({ data: { name: "Двойник" } })).rejects.toMatchObject({
      code: "P2002",
    })
  })

  it("регистр различает база, но не роутер: «Аналитика» и «аналитика»", async () => {
    // Граница зафиксирована замером: индекс SQLite чувствителен к регистру, а
    // assertStageNameFree — нет. Оставлять «оплата» рядом с «Аналитика» нельзя,
    // поэтому задерживает именно проверка в роутере, а не база.
    const admin = makeCaller("ADMIN")
    await admin.pipeline.createStage({ name: "Аналитика" })
    await expect(admin.pipeline.createStage({ name: "аналитика" })).rejects.toMatchObject({
      code: "CONFLICT",
    })
    expect(await prisma.pipelineStage.count({ where: { name: "аналитика" } })).toBe(0)
  })
})
