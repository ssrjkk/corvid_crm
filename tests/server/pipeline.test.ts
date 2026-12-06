import { beforeAll, describe, expect, it } from "vitest"
import { prisma } from "@/lib/prisma"
import { trpcToastMessage } from "@/server/error-format"
import { makeCaller, resetDb, seedStages } from "../helpers"

beforeAll(async () => {
  await resetDb()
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

  it("смена типа этапа приводит статусы стоящих на нём сделок", async () => {
    const admin = makeCaller("ADMIN")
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

describe("deals.tags", () => {
  it("теги сохраняются и обновляются", async () => {
    const admin = makeCaller("ADMIN")
    const deal = await admin.deals.create({ title: "С тегами", tags: "срочно, крупный" })
    expect(deal.tags).toBe("срочно, крупный")

    const updated = await admin.deals.update({ id: deal.id, tags: "vip" })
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
