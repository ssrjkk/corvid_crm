import { beforeAll, describe, expect, it } from "vitest"
import { LIMITS } from "@/server/validation"
import { DETAIL_ACTIVITY_LIMIT } from "@/lib/list-limits"
import { prisma } from "@/lib/prisma"
import { makeCaller, resetDb, seedAuthor, seedStages } from "../helpers"

const admin = makeCaller("ADMIN")
const manager = makeCaller("MANAGER")
const viewer = makeCaller("VIEWER")

let companyId: string
let dealId: string
let contactId: string

beforeAll(async () => {
  await resetDb()
  await seedAuthor()
  await seedStages()
  const company = await admin.companies.create({ name: "ООО Агрегатор" })
  companyId = company.id
  const deal = await admin.deals.create({ title: "Сделка агрегатора", companyId })
  dealId = deal.id
  const contact = await admin.contacts.create({ firstName: "Мария", companyId })
  contactId = contact.id
  // Активности по обоим путям: к контакту компании и к её сделке.
  await admin.activities.create({ type: "NOTE", content: "Заметка у контакта", contactId })
  await admin.activities.create({ type: "CALL", content: "Звонок по сделке", dealId })
})

describe("companies.getById — агрегация активностей", () => {
  it("собирает активности и от контактов компании, и от её сделок", async () => {
    const found = await admin.companies.getById({ id: companyId })
    expect(found).not.toBeNull()
    expect(found!.contacts.some((c) => c.id === contactId)).toBe(true)
    expect(found!.deals.some((d) => d.id === dealId)).toBe(true)
    const contents = found!.activities.map((a) => a.content)
    expect(contents).toContain("Заметка у контакта")
    expect(contents).toContain("Звонок по сделке")
  })

  it("несуществующая компания — null", async () => {
    expect(await admin.companies.getById({ id: "no-such" })).toBeNull()
  })
})

describe("contacts.update", () => {
  it("меняет поля", async () => {
    const updated = await admin.contacts.update({
      id: contactId,
      expectedUpdatedAt: (await admin.contacts.getById({ id: contactId }))!.updatedAt,
      firstName: "Мария-2",
      position: "CTO",
    })
    expect(updated.firstName).toBe("Мария-2")
    expect(updated.position).toBe("CTO")
  })

  it("открепляет компанию через null companyId", async () => {
    const detached = await admin.contacts.update({
      id: contactId,
      expectedUpdatedAt: (await admin.contacts.getById({ id: contactId }))!.updatedAt,
      companyId: null,
    })
    expect(detached.companyId).toBeNull()
  })

  it("VIEWER не может обновлять", async () => {
    await expect(viewer.contacts.update({
      id: contactId,
      expectedUpdatedAt: (await admin.contacts.getById({ id: contactId }))!.updatedAt,
      firstName: "Хакер",
    })).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
  })
})

describe("contacts.delete — только ADMIN", () => {
  it("MANAGER не может, ADMIN может", async () => {
    const temp = await admin.contacts.create({ firstName: "Временный" })
    await expect(manager.contacts.delete({ id: temp.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    await expect(admin.contacts.delete({ id: temp.id })).resolves.toBeDefined()
    expect(await admin.contacts.getById({ id: temp.id })).toBeNull()
  })
})

describe("activities.getAll + delete", () => {
  it("лента читается любым залогиненным и отсортирована от новых к старым", async () => {
    const page = await viewer.activities.getAll()
    expect(page.items.length).toBeGreaterThanOrEqual(2)
    const times = page.items.map((a) => new Date(a.createdAt).getTime())
    expect(times).toEqual([...times].sort((a, b) => b - a))
  })

  it("delete — только ADMIN", async () => {
    const act = await admin.activities.create({ content: "На удаление" })
    await expect(manager.activities.delete({ id: act.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    // Позитивный контроль до удаления: запись обязана быть видна в ленте,
    // иначе «исчезла» стало бы истиной про запись, которой там и не было.
    const feedBefore = await viewer.activities.getAll()
    expect(feedBefore.items.some((row) => row.id === act.id), "запись не попала в первую страницу ленты").toBe(true)
    const removed = await admin.activities.delete({ id: act.id })
    expect(removed.id).toBe(act.id)
    const feed = await viewer.activities.getAll()
    expect(feed.items.some((row) => row.id === act.id)).toBe(false)
  })
})

describe("projects.getAll / getById / update (даты)", () => {
  let projectId: string

  it("create + getAll с счётчиком задач; getById с задачами и сделкой", async () => {
    const deal2 = await admin.deals.create({ title: "Сделка проекта getAll" })
    const project = await admin.projects.create({
      name: "Проект getAll",
      dealId: deal2.id,
      deadline: "2026-12-31",
    })
    projectId = project.id
    await admin.tasks.create({ title: "Задача проекта", projectId: project.id, dealId: deal2.id })

    const page = await viewer.projects.getAll()
    const mine = page.items.find((p) => p.id === projectId)
    expect(mine?._count.tasks).toBe(1)

    const found = await admin.projects.getById({ id: projectId })
    expect(found?.deal.title).toBe("Сделка проекта getAll")
    expect(found?.tasks.map((t) => t.title)).toContain("Задача проекта")
  })

  it("update парсит строку в дату и умеет очищать через null", async () => {
    const original = await admin.projects.getById({ id: projectId })
    expect(original).not.toBeNull()
    const updated = await admin.projects.update({
      id: projectId,
      expectedUpdatedAt: original!.updatedAt,
      startDate: "2026-01-10",
      deadline: null,
      description: "Fresh description",
    })
    expect(updated.startDate).toBeInstanceOf(Date)
    expect(updated.deadline).toBeNull()
    expect(updated.updatedAt.getTime()).toBeGreaterThan(original!.updatedAt.getTime())

    // A different editor submitting a stale full form must not restore the old
    // deadline/description over the first editor's committed update.
    await expect(admin.projects.update({
      id: projectId,
      expectedUpdatedAt: original!.updatedAt,
      name: "Stale name",
      description: "Stale description",
      deadline: "2026-12-31",
    })).rejects.toMatchObject({ code: "CONFLICT" })
    const current = await admin.projects.getById({ id: projectId })
    expect(current).toMatchObject({
      name: original!.name,
      description: "Fresh description",
      deadline: null,
      updatedAt: updated.updatedAt,
    })

    const retried = await admin.projects.update({
      id: projectId,
      expectedUpdatedAt: updated.updatedAt,
      name: "Fresh retry",
    })
    expect(retried.name).toBe("Fresh retry")
    expect(retried.description).toBe("Fresh description")
  })

  it("VIEWER не может менять проект", async () => {
    await expect(
      viewer.projects.update({ id: projectId, expectedUpdatedAt: new Date(), status: "COMPLETED" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
  })
})

describe("activities.create — автор и размер содержания", () => {
  // Замер production-сервера: созданная через API заметка приходила с
  // `userId: null`, поэтому «Автор: …» в таймлайне (src/components/detail/
  // activity-timeline.tsx) не появлялся никогда — история сделки не имеет
  // автора. И второе: содержание ограничивалось лимитом ЗАГОЛОВКА (200), а не
  // лимитом текста (2000), то есть абзац звонка не помещался.
  it("заметка помнит, кто её написал", async () => {
    const act = await admin.activities.create({ content: "Кто звонил" })
    expect(act.userId).toBe("test-user")
    const found = await admin.activities.getAll()
    const row = found.items.find((item) => item.id === act.id)
    expect(row?.user?.name).toBe("Тест Пользователь")
  })

  it("содержание принимает абзац", async () => {
    const note = "Переговоры о поставке. ".repeat(86)
    expect(note.length).toBeGreaterThan(LIMITS.title)
    expect(note.length).toBeLessThanOrEqual(LIMITS.text)
    const act = await admin.activities.create({ content: note.trim() })
    expect(act.content.length).toBeGreaterThan(LIMITS.title)
  })

  it("сверх LIMITS.text — отказ по-русски, а не обрезка", async () => {
    await expect(
      admin.activities.create({ content: "x".repeat(LIMITS.text + 1) })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: /до 2000 символов/ })
  })
})

describe("карточки записей: лента активностей ограничена", () => {
  it("сделка, контакт и компания отдают последние DETAIL_ACTIVITY_LIMIT и полное число", async () => {
    const owner = await admin.companies.create({ name: "ООО Длинная история" })
    const contact = await admin.contacts.create({ firstName: "Лента", companyId: owner.id })
    const deal = await admin.deals.create({
      title: "Сделка с длинной историей",
      companyId: owner.id,
      contactId: contact.id,
    })
    const base = Date.UTC(2026, 0, 1)
    await prisma.activity.createMany({
      data: Array.from({ length: DETAIL_ACTIVITY_LIMIT + 5 }, (_, i) => ({
        type: "NOTE" as const,
        content: `Лента ${i}`,
        dealId: deal.id,
        contactId: contact.id,
        createdAt: new Date(base + i * 1000),
      })),
    })

    const loadedDeal = await admin.deals.getById({ id: deal.id })
    expect(loadedDeal?.activities).toHaveLength(DETAIL_ACTIVITY_LIMIT)
    expect(loadedDeal?.activityTotal).toBe(DETAIL_ACTIVITY_LIMIT + 5)
    // Свежие сверху: последняя запись набора — первая в ленте.
    expect(loadedDeal?.activities[0].content).toBe(`Лента ${DETAIL_ACTIVITY_LIMIT + 4}`)

    const loadedContact = await admin.contacts.getById({ id: contact.id })
    expect(loadedContact?.activities).toHaveLength(DETAIL_ACTIVITY_LIMIT)
    expect(loadedContact?.activityTotal).toBe(DETAIL_ACTIVITY_LIMIT + 5)

    const loadedCompany = await admin.companies.getById({ id: owner.id })
    expect(loadedCompany?.activities).toHaveLength(DETAIL_ACTIVITY_LIMIT)
    expect(loadedCompany?.activityTotal).toBe(DETAIL_ACTIVITY_LIMIT + 5)
  })
})
