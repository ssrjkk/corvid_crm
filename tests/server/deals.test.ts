import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { prisma } from "@/lib/prisma"
import { makeCaller, resetDb, seedCompany, seedStages } from "../helpers"

let stages: Awaited<ReturnType<typeof seedStages>>
let companyId: string

beforeAll(async () => {
  await resetDb()
  stages = await seedStages()
  companyId = (await seedCompany()).id
})

describe("deals.create", () => {
  it("без этапа сделка попадает на первый этап воронки", async () => {
    const caller = makeCaller("ADMIN")
    const deal = await caller.deals.create({ title: "Сделка без этапа" })
    expect(deal.stageId).toBe(stages[0].id)
  })

  it("явный этап сохраняется", async () => {
    const caller = makeCaller("ADMIN")
    const deal = await caller.deals.create({
      title: "Сделка с этапом",
      value: 100000,
      companyId,
      stageId: stages[1].id,
    })
    expect(deal.stageId).toBe(stages[1].id)
    expect(Number(deal.value)).toBe(100000)
    expect(deal.company?.name).toBe("ООО Тест")
  })

  it("сделка, созданная в успешном этапе, сразу WON с датой закрытия", async () => {
    const caller = makeCaller("ADMIN")
    const deal = await caller.deals.create({
      title: "Сразу выиграна",
      stageId: stages[3].id,
    })
    expect(deal.status).toBe("WON")
    expect(deal.closedAt).not.toBeNull()
  })
})

describe("deals.updateStatus", () => {
  it("WON фиксирует закрытие, LOST тоже, OPEN сбрасывает", async () => {
    const caller = makeCaller("ADMIN")
    const deal = await caller.deals.create({ title: "Статусная" })

    const won = await caller.deals.updateStatus({ id: deal.id, status: "WON" })
    expect(won.status).toBe("WON")
    expect(won.closedAt).not.toBeNull()
    // Доска не расходится со статусом: сделка уходит в WON-этап.
    expect(won.stageId).toBe(stages[3].id)

    const reopened = await caller.deals.updateStatus({ id: deal.id, status: "OPEN" })
    expect(reopened.status).toBe("OPEN")
    expect(reopened.closedAt).toBeNull()
    expect(reopened.stageId).toBe(stages[0].id)
  })
})

describe("deals.getById", () => {
  it("возвращает сделку со связями, 404-логика через null", async () => {
    const caller = makeCaller("ADMIN")
    const deal = await caller.deals.create({ title: "Связанная" })
    const found = await caller.deals.getById({ id: deal.id })
    expect(found?.title).toBe("Связанная")
    expect(Array.isArray(found?.tasks)).toBe(true)
    expect(Array.isArray(found?.activities)).toBe(true)

    const missing = await caller.deals.getById({ id: "no-such-id" })
    expect(missing).toBeNull()
  })
})

describe("deals: stage contract", () => {
  const oldClosedAt = new Date("2001-02-03T04:05:06.000Z")
  const statuses = ["OPEN", "WON", "LOST"] as const
  const methods = ["update", "updateStage", "updateStatus"] as const

  beforeEach(async () => {
    await resetDb()
    stages = await seedStages()
  })

  for (const method of methods) {
    for (const from of statuses) {
      it.each(statuses)(`${method}: ${from} -> %s synchronizes and preserves only unchanged closure`, async (status) => {
        const caller = makeCaller("ADMIN")
        const source = stages.find((stage) => stage.kind === from)!
        const target = stages.find((stage) => stage.kind === status)!
        const deal = await prisma.deal.create({
          data: { title: "Переход", stageId: source.id, status: from, closedAt: oldClosedAt },
        })
        const started = Date.now()
        const updated = method === "updateStatus"
          ? await caller.deals.updateStatus({ id: deal.id, status })
          : await caller.deals[method]({ id: deal.id, expectedUpdatedAt: deal.updatedAt, stageId: target.id })
        expect(updated.stageId).toBe(target.id)
        expect(updated.status).toBe(status)
        if (status === "OPEN") expect(updated.closedAt).toBeNull()
        else if (from === status) expect(updated.closedAt).toEqual(oldClosedAt)
        else {
          expect(updated.closedAt!.getTime()).toBeGreaterThanOrEqual(started)
          expect(updated.closedAt!.getTime()).toBeLessThanOrEqual(Date.now())
        }
        expect(await prisma.deal.findUnique({ where: { id: deal.id } })).toEqual(updated)
      })
    }
  }

  it.each(statuses)("create derives %s from stage", async (status) => {
    const stage = stages.find((item) => item.kind === status)!
    const started = Date.now()
    const deal = await makeCaller().deals.create({ title: "Создание", stageId: stage.id })
    expect(deal.status).toBe(status)
    if (status === "OPEN") expect(deal.closedAt).toBeNull()
    else expect(deal.closedAt!.getTime()).toBeGreaterThanOrEqual(started)
  })

  it.each(["create", "update", "updateStage"] as const)("%s: explicit null leaves no stage and reopens", async (method) => {
    const caller = makeCaller()
    const deal = await prisma.deal.create({
      data: { title: "Без этапа", stageId: stages[3].id, status: "WON", closedAt: oldClosedAt },
    })
    const updated = method === "create"
      ? await caller.deals.create({ title: "Явный null", stageId: null })
      : await caller.deals[method]({ id: deal.id, expectedUpdatedAt: deal.updatedAt, stageId: null })
    expect(updated).toMatchObject({ stageId: null, status: "OPEN", closedAt: null })
  })

  it.each(["create", "update", "updateStage"] as const)("%s: unknown stage returns NOT_FOUND without writes", async (method) => {
    const caller = makeCaller()
    const deal = await caller.deals.create({ title: "До ошибки" })
    const before = await prisma.deal.findMany()
    const request = method === "create"
      ? caller.deals.create({ title: "Не записывать", stageId: "absent" })
      : caller.deals[method]({ id: deal.id, expectedUpdatedAt: deal.updatedAt, stageId: "absent" })
    await expect(request).rejects.toMatchObject({ code: "NOT_FOUND" })
    expect(await prisma.deal.findMany()).toEqual(before)
  })

  it.each(statuses)("updateStatus: missing %s stage fails without writes", async (status) => {
    const caller = makeCaller()
    const source = stages.find((stage) => stage.kind !== status)!
    const deal = await caller.deals.create({ title: "Нет целевого этапа", stageId: source.id })
    await prisma.pipelineStage.deleteMany({ where: { kind: status } })
    const before = await prisma.deal.findUniqueOrThrow({ where: { id: deal.id } })
    await expect(caller.deals.updateStatus({ id: deal.id, status })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    expect(await prisma.deal.findUnique({ where: { id: deal.id } })).toEqual(before)
  })

  it("update without stage leaves terminal status and timestamp alone", async () => {
    const deal = await prisma.deal.create({
      data: { title: "До", stageId: stages[3].id, status: "WON", closedAt: oldClosedAt },
    })
    const updated = await makeCaller().deals.update({ id: deal.id, expectedUpdatedAt: deal.updatedAt, title: "После" })
    expect(updated).toMatchObject({ title: "После", stageId: stages[3].id, status: "WON", closedAt: oldClosedAt })
  })

  it("moving between terminal stages of the same kind preserves closure", async () => {
    const target = await prisma.pipelineStage.create({ data: { name: "Другой успех", kind: "WON" } })
    const deal = await prisma.deal.create({
      data: { title: "Повторный успех", stageId: stages[3].id, status: "WON", closedAt: oldClosedAt },
    })
    const updated = await makeCaller().deals.updateStage({ id: deal.id, stageId: target.id })
    expect(updated).toMatchObject({ stageId: target.id, status: "WON", closedAt: oldClosedAt })
  })

  for (const method of ["updateStage", "updateStatus"] as const) {
    it.each([0, -1000])(`${method}: frozen clock offset %i invalidates full forms, even on repeated closure`, async (offset) => {
      const caller = makeCaller()
      const field = await caller.customFields.create({ entityType: "DEAL", label: "Сохранить значение", type: "TEXT" })
      const deal = await caller.deals.create({
        title: "Сохранить сделку", description: "Описание", value: 500, tags: "vip",
        fields: [{ fieldId: field.id, value: "Сохранить поле" }],
      })
      const initial = deal.updatedAt.getTime()
      const change = (status: "OPEN" | "WON") => method === "updateStage"
        ? caller.deals.updateStage({ id: deal.id, stageId: stages.find((stage) => stage.kind === status)!.id })
        : caller.deals.updateStatus({ id: deal.id, status })
      vi.useFakeTimers({ toFake: ["Date"] })
      vi.setSystemTime(initial + offset)
      try {
        const won = await change("WON")
        const before = await caller.deals.getById({ id: deal.id })
        expect(won.updatedAt.getTime()).toBe(initial + 1)
        expect(won.closedAt).toEqual(new Date(initial + offset))
        await expect(caller.deals.update({
          id: deal.id, expectedUpdatedAt: deal.updatedAt, title: "Устаревшая форма",
          stageId: deal.stageId, description: "Потеря описания", value: 0, tags: null, fields: [],
        })).rejects.toMatchObject({ code: "CONFLICT" })
        expect(await prisma.deal.findUnique({ where: { id: deal.id } })).toEqual(won)
        expect(await caller.deals.getById({ id: deal.id })).toEqual(before)

        const repeated = await change("WON")
        expect(repeated.updatedAt.getTime()).toBe(initial + 2)
        expect(repeated.closedAt).toEqual(won.closedAt)
        const edited = await caller.deals.update({
          id: deal.id, expectedUpdatedAt: repeated.updatedAt, title: "Свежая форма", stageId: repeated.stageId,
        })
        expect(edited.updatedAt.getTime()).toBe(initial + 3)
        expect(edited.closedAt).toEqual(won.closedAt)
        const reopened = await change("OPEN")
        expect(reopened.updatedAt.getTime()).toBe(initial + 4)
        expect(reopened.closedAt).toBeNull()
      } finally {
        vi.useRealTimers()
      }
    })
  }

  it.each(["create", ...methods] as const)("%s reads and writes through its transaction client", async (method) => {
    const caller = makeCaller()
    const deal = await caller.deals.create({ title: "Транзакция" })
    const block = () => { throw new Error("global client used") }
    const guards = [
      vi.spyOn(prisma.pipelineStage, "findFirst").mockImplementation(block),
      vi.spyOn(prisma.pipelineStage, "findUnique").mockImplementation(block),
      vi.spyOn(prisma.deal, "findUnique").mockImplementation(block),
      vi.spyOn(prisma.deal, "create").mockImplementation(block),
      vi.spyOn(prisma.deal, "update").mockImplementation(block),
      vi.spyOn(prisma.deal, "updateMany").mockImplementation(block),
      vi.spyOn(prisma.deal, "findUniqueOrThrow").mockImplementation(block),
    ]
    try {
      const updated = method === "create"
        ? await caller.deals.create({ title: "Транзакция создания" })
        : method === "updateStatus"
          ? await caller.deals.updateStatus({ id: deal.id, status: "WON" })
          : await caller.deals[method]({ id: deal.id, expectedUpdatedAt: deal.updatedAt, stageId: stages[3].id })
      expect(updated.status).toBe(method === "create" ? "OPEN" : "WON")
      for (const guard of guards) expect(guard).not.toHaveBeenCalled()
    } finally {
      for (const guard of guards) guard.mockRestore()
    }
  })
})

describe("pipeline.getStages", () => {
  it("этапы отсортированы по order", async () => {
    const caller = makeCaller("VIEWER")
    const list = await caller.pipeline.getStages()
    expect(list.map((s) => s.name)).toEqual([
      "Новая",
      "Переговоры",
      "Договор",
      "Выиграна",
      "Проиграна",
    ])
  })
})
