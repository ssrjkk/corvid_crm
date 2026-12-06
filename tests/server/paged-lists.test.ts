import { beforeAll, describe, expect, it, vi } from "vitest"
import { prisma } from "@/lib/prisma"
import { makeCaller, resetDb, seedStages } from "../helpers"
import { LIST_PAGE_DEFAULT, LIST_PAGE_MAX, lastPageSkip } from "@/lib/list-limits"
import { CustomEntityType } from "@/generated/prisma/client"
import type { ListResult } from "@/server/list-query"

/**
 * Гейт W4.1: ни один `getAll` не отдаёт таблицу целиком, а `total` считает ровно
 * тот `where`, по которому резается страница. До правки все девять процедур
 * возвращали массив: 10 000 сделок = 10 000 объектов в JSON, в кэше React Query
 * и в `useMemo` каждой фильтрации, а счётчик на экране показывал длину массива.
 *
 * Мутация M35 — снять `take` в одном из девяти запросов: краснеет тест
 * «дефолт обрезает таблицу» (страница станет длиннее лимита). Поднять потолок в
 * `listPageSchema` без изменения гейта: краснеет отказ на `LIST_PAGE_MAX + 1`.
 */

const caller = makeCaller("ADMIN")
/** Больше дефолтной страницы — иначе «обрезка» в тестах была бы неотличима от «всей таблицы». */
const OVER_DEFAULT = LIST_PAGE_DEFAULT + 5

function assertPageShape(page: ListResult<unknown>, label: string): void {
  expect(Array.isArray(page.items), label).toBe(true)
  expect(Number.isInteger(page.total), label).toBe(true)
  expect(page.total, label).toBeGreaterThanOrEqual(page.items.length)
  expect(page.limit, label).toBeLessThanOrEqual(LIST_PAGE_MAX)
  expect(page.items.length, label).toBeLessThanOrEqual(page.limit)
  expect(page.offset, label).toBeGreaterThanOrEqual(0)
}

beforeAll(async () => {
  await resetDb()
  // `resetDb` вычищает бизнес-таблицы, но не заявки: счётчик `leads` обязан
  // считаться с этого дерева, а не с остатков чужого файла.
  await prisma.lead.deleteMany()
  await seedStages()
  for (let index = 0; index < OVER_DEFAULT; index++) {
    await prisma.company.create({ data: { name: `Ромашка ${index + 1}` } })
  }
})

describe("W4: дефолтный вызов отдаёт страницу, а не таблицу", () => {
  it("companies без входа урезаны до LIST_PAGE_DEFAULT, total знает всю таблицу", async () => {
    const page = await caller.companies.getAll()
    expect(page.limit).toBe(LIST_PAGE_DEFAULT)
    expect(page.offset).toBe(0)
    expect(page.items).toHaveLength(LIST_PAGE_DEFAULT)
    expect(page.total).toBe(OVER_DEFAULT)
    expect(page.total).toBe(await prisma.company.count())
  })

  it("девять getAll отвечают одной формой {items,total,limit,offset}", async () => {
    const stage = await prisma.pipelineStage.findFirstOrThrow({ orderBy: { order: "asc" } })
    const company = await prisma.company.findFirstOrThrow()
    await prisma.contact.create({ data: { firstName: "Анна", companyId: company.id } })
    const deal = await prisma.deal.create({ data: { title: "Тендер", stageId: stage.id, companyId: company.id } })
    await prisma.task.create({ data: { title: "Договор", dealId: deal.id, dueDate: new Date("2026-12-10T12:00:00.000Z") } })
    await prisma.project.create({ data: { name: "Редизайн", dealId: deal.id, deadline: new Date("2026-12-20T12:00:00.000Z") } })
    await prisma.activity.create({ data: { content: "Позвонили", dealId: deal.id } })
    await prisma.lead.create({ data: { name: "Заявка с сайта", email: "lead@example.com" } })
    await prisma.customField.create({
      data: { entityType: CustomEntityType.DEAL, label: "Бюджет", type: "TEXT" },
    })
    await caller.invoices.create({ items: [{ name: "Работы", qty: 1, price: 1000 }] })

    const procedures: Array<[string, () => Promise<ListResult<unknown>>, () => Promise<number>]> = [
      ["deals", () => caller.deals.getAll(), () => prisma.deal.count()],
      ["companies", () => caller.companies.getAll(), () => prisma.company.count()],
      ["contacts", () => caller.contacts.getAll(), () => prisma.contact.count()],
      ["invoices", () => caller.invoices.getAll(), () => prisma.invoice.count()],
      ["tasks", () => caller.tasks.getAll(), () => prisma.task.count()],
      ["projects", () => caller.projects.getAll(), () => prisma.project.count()],
      ["activities", () => caller.activities.getAll(), () => prisma.activity.count()],
      ["leads", () => caller.leads.getAll(), () => prisma.lead.count()],
      ["customFields", () => caller.customFields.getAll(), () => prisma.customField.count()],
    ]

    for (const [label, call, count] of procedures) {
      const page = await call()
      assertPageShape(page, label)
      // Счётчик обязан равняться всей таблице ровно при отсутствии фильтра —
      // иначе «Всего N» под списком невозможно отличить от длины страницы.
      expect(page.total, label).toBe(await count())
      expect(page.items.length, label).toBeGreaterThan(0)
    }
  })
})

describe("W4: потолок страницы отказывает, а не подрезается молча", () => {
  it("LIST_PAGE_MAX проходит", async () => {
    const page = await caller.companies.getAll({ take: LIST_PAGE_MAX })
    expect(page.limit).toBe(LIST_PAGE_MAX)
    expect(page.items.length).toBeLessThanOrEqual(LIST_PAGE_MAX)
    expect(page.total).toBe(OVER_DEFAULT)
  })

  it.each([
    ["больше потолка", LIST_PAGE_MAX + 1, `не больше ${LIST_PAGE_MAX}`],
    ["ноль", 0, "не меньше 1"],
    ["отрицательное", -5, "не меньше 1"],
    ["дробное", 10.5, "целое число"],
  ])("take %s отклоняется русским сообщением «%s»", async (_label, take, message) => {
    await expect(caller.companies.getAll({ take })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    try {
      await caller.companies.getAll({ take })
    } catch (error) {
      // Именно это сообщение, а не «любое»: иначе отсекается не потолок, а
      // что-то случайное, и гейт молчит на настоящей регрессии.
      expect((error as { message: string }).message).toContain(message)
    }
  })

  it.each([
    ["skip отрицательный", -1],
    ["skip дробный", 2.5],
  ])("%s отклоняется", async (_label, skip) => {
    await expect(caller.companies.getAll({ skip })).rejects.toMatchObject({ code: "BAD_REQUEST" })
  })

  // «skip за концом таблицы» переехал в конец файла: вместо пустой страницы
  // сервер теперь отдаёт последнюю законную.
})

describe("W4: страницы не пересекаются и покрывают выборку", () => {
  beforeAll(async () => {
    for (let index = 0; index < 23; index++) {
      await prisma.company.create({ data: { name: `Пагинация ${index + 1}` } })
    }
  })

  it("шаг по 7 отдаёт 23 разных id и ни одного дубля", async () => {
    const seen: string[] = []
    let total = 0
    for (let skip = 0; skip < 23; skip += 7) {
      const page = await caller.companies.getAll({ search: "Пагинация", take: 7, skip })
      total = page.total
      expect(page.total).toBe(23)
      expect(page.offset).toBe(skip)
      expect(page.items.length).toBe(Math.min(7, 23 - skip))
      seen.push(...page.items.map((company) => company.id))
    }
    expect(total).toBe(23)
    expect(seen).toHaveLength(23)
    expect(new Set(seen).size).toBe(23)
  })

  it("VIEWER видит ту же границу, что и ADMIN", async () => {
    const viewer = makeCaller("VIEWER")
    const page = await viewer.companies.getAll()
    expect(page.limit).toBe(LIST_PAGE_DEFAULT)
    expect(page.items).toHaveLength(LIST_PAGE_DEFAULT)
    await expect(viewer.companies.getAll({ take: LIST_PAGE_MAX + 1 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    })
  })
})

describe("W4: total считает фильтр, а не весь экран", () => {
  const window = { createdGte: "2026-11-29T00:00:00.000+03:00", createdLt: "2026-11-30T00:00:00.000+03:00" }

  beforeAll(async () => {
    const stage = await prisma.pipelineStage.findFirstOrThrow({ orderBy: { order: "asc" } })
    for (let index = 0; index < 4; index++) {
      await prisma.deal.create({
        data: { title: `В окне ${index}`, stageId: stage.id, createdAt: new Date("2026-11-29T09:00:00.000+03:00") },
      })
    }
    await prisma.deal.create({
      data: { title: "Сосулька", stageId: stage.id, createdAt: new Date("2026-12-01T09:00:00.000+03:00") },
    })
  })

  it("take меньше фильтра: total = 4, items = 2", async () => {
    const page = await caller.deals.getAll({ ...window, take: 2 })
    expect(page.total).toBe(4)
    expect(page.items).toHaveLength(2)
    expect(page.items.every((deal) => deal.title.startsWith("В окне"))).toBe(true)
  })

  it("окно не оставляет за бортом свои же строки", async () => {
    const page = await caller.deals.getAll(window)
    expect(page.total).toBe(4)
    expect(page.items.map((deal) => deal.title).sort()).toEqual(
      ["В окне 0", "В окне 1", "В окне 2", "В окне 3"],
    )
  })
})

describe("W4: страница за концом таблицы", () => {
  // Живое наблюдение: `skip` живёт в стейте страницы и сбрасывается только при
  // создании. Удалил хвост последней страницы — запрос уходит с skip=50 при
  // total=48, сервер отвечает пустым массивом, и список печатает «Счетов пока
  // нет» над сорока восемью счетами. Границу знает сервер, поэтому и возвращать
  // законную страницу обязан он: восемь клиентов не обязаны помнить про clamp.
  it("устаревший skip отдаёт последнюю законную страницу, а не пустоту", async () => {
    const total = await prisma.company.count()
    const last = lastPageSkip(LIST_PAGE_DEFAULT, total)
    const page = await caller.companies.getAll({ take: LIST_PAGE_DEFAULT, skip: total + 200 })
    expect(page.total).toBe(total)
    expect(page.offset).toBe(last)
    expect(page.items).toHaveLength(total - last)
    expect(page.items.length).toBeGreaterThan(0)

    // Тот же исход на маленьком take (старый тест требовал `items: []` — он
    // описывал поломку, а не контракт).
    const small = await caller.companies.getAll({ take: 10, skip: total + 100 })
    expect(small.offset).toBe(lastPageSkip(10, total))
    expect(small.items).toHaveLength(total - lastPageSkip(10, total))
  })

  it("законный skip не плодит второй заход в базу", async () => {
    const spy = vi.spyOn(prisma.company, "findMany")
    const page = await caller.companies.getAll({ take: LIST_PAGE_DEFAULT, skip: 0 })
    expect(page.offset).toBe(0)
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })

  it("пустая таблица остаётся пустой: никакая страница не выдумывается", async () => {
    await prisma.invoice.deleteMany()
    const page = await caller.invoices.getAll({ take: LIST_PAGE_DEFAULT, skip: 100 })
    expect(page.total).toBe(0)
    expect(page.items).toEqual([])
    expect(page.offset).toBe(0)
  })
})
