import { beforeAll, describe, expect, it, vi } from "vitest"
import { resolveFieldValues } from "@/server/custom-fields"
import { prisma } from "@/lib/prisma"
import { trpcToastMessage } from "@/server/error-format"
import { makeCaller, resetDb, seedAuthor } from "../helpers"

/**
 * V32 «Универсальность»: кастомные поля сделки.
 * Роли (определения — только админ), типизация значений на сервере
 * (число/дата/вариант из списка), транзакционность («полусделки» нет),
 * замена значений при update, каскадное удаление.
 */

let areaFieldId: string
let typeFieldId: string

beforeAll(async () => {
  await resetDb()
  await seedAuthor()
  const admin = makeCaller("ADMIN")
  areaFieldId = (
    await admin.customFields.create({ entityType: "DEAL", label: "Площадь, м²", type: "NUMBER" })
  ).id
  typeFieldId = (
    await admin.customFields.create({
      entityType: "DEAL",
      label: "Тип объекта",
      type: "SELECT",
      options: ["Квартира", "Дом"],
    })
  ).id
})

describe("customFields: определения", () => {
  it("SELECT без вариантов отклоняется", async () => {
    const admin = makeCaller("ADMIN")
    await expect(
      admin.customFields.create({ entityType: "DEAL", label: "Без вариантов", type: "SELECT" })
    ).rejects.toThrow(/вариант/)
  })

  it("дубликат названия поля отклоняется по-русски", async () => {
    const admin = makeCaller("ADMIN")
    const duplicateError = await admin.customFields
      .create({ entityType: "DEAL", label: "Площадь, м²", type: "TEXT" })
      .catch((error: unknown) => error)
    expect(duplicateError).toMatchObject({ code: "CONFLICT" })
    // V38: текст ожидаемой ошибки доходит до тоста, а не прячется за INTERNAL.
    expect(trpcToastMessage(duplicateError as { code: string; message: string })).toMatch(
      /таким названием/
    )
  })

  it("MANAGER и VIEWER не правят определения (FORBIDDEN), но читают", async () => {
    const manager = makeCaller("MANAGER")
    await expect(manager.customFields.create({ entityType: "DEAL", label: "X", type: "TEXT" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    const viewer = makeCaller("VIEWER")
    await expect(viewer.customFields.delete({ id: areaFieldId })).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    const page = await viewer.customFields.getAll({ entityType: "DEAL" })
    expect(page.items).toHaveLength(2)
  })

  it("reorder отдаёт поля в переданном порядке", async () => {
    const admin = makeCaller("ADMIN")
    const reordered = await admin.customFields.reorder({
      entityType: "DEAL",
      ids: [typeFieldId, areaFieldId],
    })
    expect(reordered.map((f) => f.id)).toEqual([typeFieldId, areaFieldId])
    await admin.customFields.reorder({
      entityType: "DEAL",
      ids: [areaFieldId, typeFieldId],
    })
  })

  it("reorder неполного или устаревшего списка отклоняется", async () => {
    const admin = makeCaller("ADMIN")
    await expect(
      admin.customFields.reorder({ entityType: "DEAL", ids: [areaFieldId] })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(
      admin.customFields.reorder({ entityType: "DEAL", ids: [areaFieldId, areaFieldId] })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })
  })

  it("переименование в дубликат отклоняется", async () => {
    const admin = makeCaller("ADMIN")
    await expect(admin.customFields.update({ id: typeFieldId, label: "Площадь, м²" })).rejects.toMatchObject(
      { code: "CONFLICT" }
    )
    // Устаревшая вкладка: поля уже нет → NOT_FOUND, а не INTERNAL.
    await expect(admin.customFields.update({ id: "nope", label: "X" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    })
    await expect(admin.customFields.delete({ id: "nope" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    })
  })
})

/**
 * Пункт 3 аудита (строка «Настройки кастомных полей не отправляют неполный
 * список как полный порядок»): `reorder` честен — неполный список отклоняется,
 * но интерфейс настроек знает только первую страницу (`PICKER_INPUT`), поэтому
 * на списке длиннее страницы кнопки «выше/ниже» были гарантированно биты:
 * сервер отвечал «Список полей устарел — обновите страницу», хотя устарел не он.
 * Относительный `move` не просит клиент знать весь список.
 */
describe("customFields.move: относительная перестановка", () => {
  async function order(entityType: "DEAL" | "COMPANY") {
    const rows = await prisma.customField.findMany({
      where: { entityType },
      select: { id: true, order: true },
      orderBy: [{ order: "asc" }, { createdAt: "asc" }],
    })
    return rows
  }

  it("двигает соседа, не требуя полного списка id", async () => {
    const admin = makeCaller("ADMIN")
    const a = (await admin.customFields.create({ entityType: "COMPANY", label: "Камера А", type: "TEXT", order: 0 })).id
    const b = (await admin.customFields.create({ entityType: "COMPANY", label: "Камера Б", type: "TEXT", order: 1 })).id
    const c = (await admin.customFields.create({ entityType: "COMPANY", label: "Камера В", type: "TEXT", order: 2 })).id

    await admin.customFields.move({ entityType: "COMPANY", id: c, direction: -1 })
    expect((await order("COMPANY")).map((f) => f.id)).toEqual([a, c, b])

    await admin.customFields.move({ entityType: "COMPANY", id: a, direction: 1 })
    expect((await order("COMPANY")).map((f) => f.id)).toEqual([c, a, b])

    await admin.customFields.move({ entityType: "COMPANY", id: b, direction: -1 })
    expect((await order("COMPANY")).map((f) => f.id)).toEqual([c, b, a])
  })

  it("на границе списка — ничего не делает, порядок не съезжает", async () => {
    const admin = makeCaller("ADMIN")
    const before = (await order("COMPANY")).map((f) => f.id)
    await admin.customFields.move({ entityType: "COMPANY", id: before[0], direction: -1 })
    await admin.customFields.move({ entityType: "COMPANY", id: before[before.length - 1], direction: 1 })
    expect((await order("COMPANY")).map((f) => f.id)).toEqual(before)
  })

  it("порядок остаётся последовательностью 0..n-1 без дыр и дублей", async () => {
    const admin = makeCaller("ADMIN")
    await admin.customFields.move({ entityType: "COMPANY", id: (await order("COMPANY"))[0].id, direction: 1 })
    expect((await order("COMPANY")).map((f) => f.order)).toEqual([0, 1, 2])
  })

  it("поле не переезжает через границу сущности", async () => {
    const admin = makeCaller("ADMIN")
    const dealBefore = (await order("DEAL")).map((f) => f.id)
    const companyBefore = (await order("COMPANY")).map((f) => f.id)
    // Поле компании в списке сделок не существует: отказ, а не перестановка.
    await expect(
      admin.customFields.move({ entityType: "DEAL", id: companyBefore[1], direction: -1 })
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
    expect((await order("DEAL")).map((f) => f.id)).toEqual(dealBefore)
    expect((await order("COMPANY")).map((f) => f.id)).toEqual(companyBefore)
  })

  it("первая страница списка правится, а reorder на ней отказал бы", async () => {
    const admin = makeCaller("ADMIN")
    for (const index of [3, 4, 5]) {
      await admin.customFields.create({ entityType: "COMPANY", label: `Камера ${index}`, type: "TEXT", order: index })
    }
    const page = await admin.customFields.getAll({ entityType: "COMPANY", take: 2, skip: 0 })
    expect(page.total).toBeGreaterThan(page.items.length)
    await expect(
      admin.customFields.reorder({ entityType: "COMPANY", ids: page.items.map((f) => f.id) })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })

    const second = page.items[1].id
    await admin.customFields.move({ entityType: "COMPANY", id: second, direction: -1 })
    expect((await order("COMPANY")).map((f) => f.order)).toEqual([0, 1, 2, 3, 4, 5])
  })

  it("несуществующее поле — NOT_FOUND, не INTERNAL; MANAGER отказывает", async () => {
    const admin = makeCaller("ADMIN")
    await expect(
      admin.customFields.move({ entityType: "COMPANY", id: "nope", direction: 1 })
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
    await expect(
      makeCaller("MANAGER").customFields.move({ entityType: "COMPANY", id: "nope", direction: 1 })
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(
      // @ts-expect-error — схема принимает только ±1; тест прогоняет 0 намеренно.
      admin.customFields.move({ entityType: "COMPANY", id: (await order("COMPANY"))[0].id, direction: 0 })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })
  })
})

describe("deals.create с кастомными полями", () => {
  it("значения сохраняются и читаются в getById с определением", async () => {
    const admin = makeCaller("ADMIN")
    const deal = await admin.deals.create({
      title: "Квартира на Лесной",
      fields: [
        { fieldId: areaFieldId, value: " 64,5 " },
        { fieldId: typeFieldId, value: "Квартира" },
      ],
    })
    const loaded = await admin.deals.getById({ id: deal.id })
    expect(loaded?.customFields).toHaveLength(2)
    const area = loaded?.customFields.find((v) => v.fieldId === areaFieldId)
    expect(area?.value).toBe("64.5")
    expect(area?.field.label).toBe("Площадь, м²")
    expect(area?.field.type).toBe("NUMBER")
  })

  it("пустые значения пропускаются, а не сохраняются пробелами", async () => {
    const admin = makeCaller("ADMIN")
    const deal = await admin.deals.create({
      title: "Сделка без полей",
      fields: [{ fieldId: areaFieldId, value: "   " }],
    })
    const loaded = await admin.deals.getById({ id: deal.id })
    expect(loaded?.customFields).toHaveLength(0)
  })

  it("невалидное значение откатывает сделку целиком (нет «полусделки»)", async () => {
    const admin = makeCaller("ADMIN")
    const before = await prisma.deal.count()
    await expect(
      admin.deals.create({
        title: "Битая площадь",
        fields: [{ fieldId: areaFieldId, value: "не число" }],
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(/Введите число/) })
    expect(await prisma.deal.count()).toBe(before)
  })

  it("неизвестный/чужой fieldId отклоняется", async () => {
    const admin = makeCaller("ADMIN")
    await expect(
      admin.deals.create({ title: "Мусорное поле", fields: [{ fieldId: "nope", value: "1" }] })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringMatching(/Неизвестное поле/),
    })
  })
})

describe("deals.update с кастомными полями", () => {
  it("полная замена: массив меняет значения, [] очищает", async () => {
    const admin = makeCaller("ADMIN")
    const deal = await admin.deals.create({
      title: "Дом с участком",
      fields: [
        { fieldId: areaFieldId, value: "100" },
        { fieldId: typeFieldId, value: "Дом" },
      ],
    })
    await admin.deals.update({
      id: deal.id,
      expectedUpdatedAt: deal.updatedAt,
      fields: [{ fieldId: areaFieldId, value: "120,5" }],
    })
    let loaded = await admin.deals.getById({ id: deal.id })
    expect(loaded?.customFields.map((v) => `${v.fieldId}:${v.value}`)).toEqual([
      `${areaFieldId}:120.5`,
    ])

    await admin.deals.update({ id: deal.id, expectedUpdatedAt: loaded!.updatedAt, fields: [] })
    loaded = await admin.deals.getById({ id: deal.id })
    expect(loaded?.customFields).toHaveLength(0)
  })

  it("update без fields не трогает значения", async () => {
    const admin = makeCaller("ADMIN")
    const deal = await admin.deals.create({
      title: "Точечная правка",
      fields: [{ fieldId: areaFieldId, value: "55" }],
    })
    await admin.deals.update({ id: deal.id, expectedUpdatedAt: deal.updatedAt, title: "Точечная правка — переименована" })
    const loaded = await admin.deals.getById({ id: deal.id })
    expect(loaded?.customFields.map((v) => v.value)).toEqual(["55"])
  })

  it("сужение вариантов SELECT удаляет выпавшие значения", async () => {
    const admin = makeCaller("ADMIN")
    const deal = await admin.deals.create({
      title: "Квартира под сужение",
      fields: [{ fieldId: typeFieldId, value: "Квартира" }],
    })
    await admin.customFields.update({ id: typeFieldId, options: ["Дом"] })
    const loaded = await admin.deals.getById({ id: deal.id })
    expect(loaded?.customFields).toHaveLength(0)
    // возвращаем варианты, чтобы другие тесты не зависели от порядка
    await admin.customFields.update({ id: typeFieldId, options: ["Квартира", "Дом"] })
  })
})

describe("deals.delete каскадом убирает значения", () => {
  it("значения не переживают удаление сделки", async () => {
    const admin = makeCaller("ADMIN")
    const deal = await admin.deals.create({
      title: "Сделка под удаление",
      fields: [{ fieldId: areaFieldId, value: "1" }],
    })
    const before = await prisma.dealFieldValue.count()
    expect(before).toBeGreaterThan(0)
    await admin.deals.delete({ id: deal.id })
    expect(await prisma.dealFieldValue.count()).toBe(before - 1)
  })
})

/**
 * V33: тот же контракт для компаний и контактов. Определения полей создаются
 * под свою сущность; values отдельными таблицами с FK-каскадом.
 */
describe("customFields: компании (V33)", () => {
  let floorFieldId: string

  beforeAll(async () => {
    const admin = makeCaller("ADMIN")
    floorFieldId = (
      await admin.customFields.create({
        entityType: "COMPANY",
        label: "Этаж офиса",
        type: "NUMBER",
      })
    ).id
  })

  it("create сохраняет значения, getById читает с определением", async () => {
    const admin = makeCaller("ADMIN")
    const company = await admin.companies.create({
      name: "ООО Кастомные поля",
      fields: [{ fieldId: floorFieldId, value: "7,5" }],
    })
    const loaded = await admin.companies.getById({ id: company.id })
    const floor = loaded?.customFields.find((v) => v.fieldId === floorFieldId)
    expect(floor?.value).toBe("7.5")
    expect(floor?.field.label).toBe("Этаж офиса")
  })

  it("MANAGER может писать значения, но не определения", async () => {
    const manager = makeCaller("MANAGER")
    await expect(
      manager.customFields.create({ entityType: "COMPANY", label: "Чужое", type: "TEXT" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    const company = await manager.companies.create({
      name: "ООО Менеджерская",
      fields: [{ fieldId: floorFieldId, value: "3" }],
    })
    const loaded = await manager.companies.getById({ id: company.id })
    expect(loaded?.customFields).toHaveLength(1)
  })

  it("update заменяет значения полностью, без fields — не трогает", async () => {
    const admin = makeCaller("ADMIN")
    const company = await admin.companies.create({
      name: "ООО Замена",
      fields: [{ fieldId: floorFieldId, value: "1" }],
    })
    await admin.companies.update({ id: company.id, expectedUpdatedAt: company.updatedAt, fields: [{ fieldId: floorFieldId, value: "9" }] })
    let loaded = await admin.companies.getById({ id: company.id })
    expect(loaded?.customFields.map((v) => v.value)).toEqual(["9"])
    await admin.companies.update({ id: company.id, expectedUpdatedAt: loaded!.updatedAt, name: "ООО Замена-2" })
    loaded = await admin.companies.getById({ id: company.id })
    expect(loaded?.customFields.map((v) => v.value)).toEqual(["9"])
  })

  it("чужой fieldId (поле сделки) отклоняется, каскад работает", async () => {
    const admin = makeCaller("ADMIN")
    await expect(
      admin.companies.create({
        name: "ООО Чужие поля",
        fields: [{ fieldId: areaFieldId, value: "1" }],
      })
    ).rejects.toThrow(/Неизвестное поле/)
    const before = await prisma.companyFieldValue.count()
    const company = await admin.companies.create({
      name: "ООО Каскад",
      fields: [{ fieldId: floorFieldId, value: "2" }],
    })
    expect(await prisma.companyFieldValue.count()).toBe(before + 1)
    await admin.companies.delete({ id: company.id })
    expect(await prisma.companyFieldValue.count()).toBe(before)
  })
})

describe("customFields: контакты (V33)", () => {
  let birthdayFieldId: string

  beforeAll(async () => {
    const admin = makeCaller("ADMIN")
    birthdayFieldId = (
      await admin.customFields.create({
        entityType: "CONTACT",
        label: "День рождения",
        type: "DATE",
      })
    ).id
  })

  it("create + getById: дата хранится как ввёл пользователь", async () => {
    const admin = makeCaller("ADMIN")
    const contact = await admin.contacts.create({
      firstName: "Анна",
      lastName: "Керн",
      fields: [{ fieldId: birthdayFieldId, value: "1990-02-11" }],
    })
    const loaded = await admin.contacts.getById({ id: contact.id })
    const birthday = loaded?.customFields.find((v) => v.fieldId === birthdayFieldId)
    expect(birthday?.value).toBe("1990-02-11")
    expect(birthday?.field.type).toBe("DATE")
  })

  it("битая дата откатывает контакт целиком", async () => {
    const admin = makeCaller("ADMIN")
    const before = await prisma.contact.count()
    await expect(
      admin.contacts.create({
        firstName: "Битая дата",
        fields: [{ fieldId: birthdayFieldId, value: "не дата" }],
      })
    ).rejects.toThrow(/Некорректная дата/)
    expect(await prisma.contact.count()).toBe(before)
  })

  it("fields: [] очищает значения", async () => {
    const admin = makeCaller("ADMIN")
    const contact = await admin.contacts.create({
      firstName: "С полями",
      fields: [{ fieldId: birthdayFieldId, value: "1980-01-01" }],
    })
    await admin.contacts.update({ id: contact.id, expectedUpdatedAt: contact.updatedAt, fields: [] })
    const loaded = await admin.contacts.getById({ id: contact.id })
    expect(loaded?.customFields).toHaveLength(0)
  })
})

describe("customFields: transaction client", () => {
  for (const entityType of ["DEAL", "COMPANY", "CONTACT"] as const) {
    it.each(["create", "update"] as const)(`${entityType} %s resolves definitions inside the write transaction`, async (method) => {
      const caller = makeCaller()
      const field = await caller.customFields.create({ entityType, label: `tx ${method}`, type: "NUMBER" })
      const fields = [{ fieldId: field.id, value: " 64,5 " }]
      const create = () => entityType === "DEAL"
        ? caller.deals.create({ title: "tx", fields })
        : entityType === "COMPANY"
          ? caller.companies.create({ name: "tx", fields })
          : caller.contacts.create({ firstName: "tx", fields })
      const existing = method === "update" ? await create() : null
      const guard = vi.spyOn(prisma.customField, "findMany").mockImplementation(() => {
        throw new Error("global definition read")
      })
      let id: string
      try {
        const record = !existing ? await create()
          : entityType === "DEAL" ? await caller.deals.update({ id: existing.id, expectedUpdatedAt: existing.updatedAt, fields })
            : entityType === "COMPANY" ? await caller.companies.update({ id: existing.id, expectedUpdatedAt: existing.updatedAt, fields })
              : await caller.contacts.update({ id: existing.id, expectedUpdatedAt: existing.updatedAt, fields })
        id = record.id
        expect(guard).not.toHaveBeenCalled()
      } finally {
        guard.mockRestore()
      }
      const loaded = entityType === "DEAL" ? await caller.deals.getById({ id })
        : entityType === "COMPANY" ? await caller.companies.getById({ id })
          : await caller.contacts.getById({ id })
      expect(loaded?.customFields).toMatchObject([{ fieldId: field.id, value: "64.5" }])
    })

    it(`${entityType} invalid replacement leaves both entity and values unchanged`, async () => {
      const caller = makeCaller()
      const field = await caller.customFields.create({ entityType, label: "tx rollback", type: "NUMBER" })
      const fields = [{ fieldId: field.id, value: "10" }]
      const record = entityType === "DEAL" ? await caller.deals.create({ title: "До", fields })
        : entityType === "COMPANY" ? await caller.companies.create({ name: "До", fields })
          : await caller.contacts.create({ firstName: "До", fields })
      const id = record.id
      const load = () => entityType === "DEAL" ? caller.deals.getById({ id })
        : entityType === "COMPANY" ? caller.companies.getById({ id })
          : caller.contacts.getById({ id })
      const before = await load()
      const invalid = [{ fieldId: field.id, value: "not a number" }]
      const expectedUpdatedAt = record.updatedAt
      const request = entityType === "DEAL" ? caller.deals.update({ id, expectedUpdatedAt, title: "После", fields: invalid })
        : entityType === "COMPANY" ? caller.companies.update({ id, expectedUpdatedAt, name: "После", fields: invalid })
          : caller.contacts.update({ id, expectedUpdatedAt, firstName: "После", fields: invalid })
      await expect(request).rejects.toMatchObject({ code: "BAD_REQUEST" })
      expect(await load()).toEqual(before)
    })
  }

  it("resolver sees an uncommitted definition through the supplied client and rolls back", async () => {
    const guard = vi.spyOn(prisma.customField, "findMany").mockImplementation(() => {
      throw new Error("global definition read")
    })
    const rollback = new Error("intentional rollback")
    let fieldId = ""
    try {
      await expect(prisma.$transaction(async (tx) => {
        const field = await tx.customField.create({ data: { entityType: "DEAL", label: "Uncommitted", type: "NUMBER" } })
        fieldId = field.id
        expect(await resolveFieldValues("DEAL", [{ fieldId, value: "1,5" }], tx)).toEqual([{ fieldId, value: "1.5" }])
        throw rollback
      })).rejects.toBe(rollback)
      expect(guard).not.toHaveBeenCalled()
    } finally {
      guard.mockRestore()
    }
    expect(await prisma.customField.findUnique({ where: { id: fieldId } })).toBeNull()
  })
})

describe("record updates: optimistic full-field replacement", () => {
  for (const entityType of ["DEAL", "COMPANY", "CONTACT"] as const) {
    async function fixture(label: string) {
      const caller = makeCaller()
      const field = await caller.customFields.create({ entityType, label: `version ${label}`, type: "TEXT" })
      const extra = await caller.customFields.create({ entityType, label: `extra ${label}`, type: "TEXT" })
      const fields = [{ fieldId: field.id, value: "Исходное значение" }]
      const record = entityType === "DEAL"
        ? await caller.deals.create({ title: "До", description: "Описание", value: 123, tags: "vip", fields })
        : entityType === "COMPANY"
          ? await caller.companies.create({ name: "До", email: "before@example.com", description: "Описание", fields })
          : await caller.contacts.create({ firstName: "До", lastName: "Фамилия", email: "before@example.com", fields })
      const id = record.id
      const load = () => entityType === "DEAL" ? caller.deals.getById({ id })
        : entityType === "COMPANY" ? caller.companies.getById({ id })
          : caller.contacts.getById({ id })
      const loadRow = () => entityType === "DEAL" ? prisma.deal.findUniqueOrThrow({ where: { id } })
        : entityType === "COMPANY" ? prisma.company.findUniqueOrThrow({ where: { id } })
          : prisma.contact.findUniqueOrThrow({ where: { id } })
      const update = (expectedUpdatedAt: Date, name: string, replacement?: typeof fields) => {
        const input = { id, expectedUpdatedAt, fields: replacement }
        return entityType === "DEAL" ? caller.deals.update({ ...input, title: name })
          : entityType === "COMPANY" ? caller.companies.update({ ...input, name })
            : caller.contacts.update({ ...input, firstName: name })
      }
      return { record, field, extra, fields, load, loadRow, update }
    }

    it.each(["replace", "clear"] as const)(`${entityType}: stale %s preserves the entire row and field-value rows`, async (mode) => {
      const { record, field, extra, fields, load, loadRow, update } = await fixture(`stale ${mode}`)
      const accepted = await update(record.updatedAt, "Другой редактор", [
        { fieldId: field.id, value: "Новое значение" },
        { fieldId: extra.id, value: "Добавлено другим редактором" },
      ])
      const before = await load()
      expect(before?.customFields).toHaveLength(2)
      await expect(update(record.updatedAt, "Устаревший черновик", mode === "clear" ? [] : fields))
        .rejects.toMatchObject({ code: "CONFLICT", message: expect.stringMatching(/уже измен[её]н/) })
      expect(await loadRow()).toEqual(accepted)
      // Включая id строк значений: delete/recreate при конфликте тоже запрещён.
      expect(await load()).toEqual(before)
    })

    it(`${entityType}: only one simultaneous submission of the same version commits`, async () => {
      const { record, field, load, loadRow, update } = await fixture("double submit")
      const results = await Promise.allSettled([
        update(record.updatedAt, "Первый", [{ fieldId: field.id, value: "Первый" }]),
        update(record.updatedAt, "Второй", [{ fieldId: field.id, value: "Второй" }]),
      ])
      const accepted = results.filter((result) => result.status === "fulfilled")
      const rejected = results.filter((result) => result.status === "rejected")
      expect(accepted).toHaveLength(1)
      expect(rejected).toHaveLength(1)
      expect(rejected[0].reason).toMatchObject({ code: "CONFLICT" })
      expect(await loadRow()).toEqual(accepted[0].value)
      const winner = results[0].status === "fulfilled" ? "Первый" : "Второй"
      expect((await load())?.customFields).toMatchObject([{ fieldId: field.id, value: winner }])
      expect(accepted[0].value.updatedAt.getTime()).toBeGreaterThan(record.updatedAt.getTime())
      const before = await load()
      await expect(update(record.updatedAt, "Повторная отправка", [])).rejects.toMatchObject({ code: "CONFLICT" })
      expect(await load()).toEqual(before)
    })

    it.each([0, -1000])(`${entityType}: frozen clock offset %i advances every version`, async (offset) => {
      const { record, field, load, loadRow, update } = await fixture(`clock ${offset}`)
      const initial = record.updatedAt.getTime()
      vi.useFakeTimers({ toFake: ["Date"] })
      vi.setSystemTime(initial + offset)
      try {
        const first = await update(record.updatedAt, "Первая правка", [{ fieldId: field.id, value: "1" }])
        const second = await update(first.updatedAt, "Вторая правка", [{ fieldId: field.id, value: "2" }])
        expect([first, second].map((row) => row.updatedAt.getTime())).toEqual([initial + 1, initial + 2])
        expect(Date.now()).toBe(initial + offset)
        const before = await load()
        await expect(update(first.updatedAt, "Устарело за миллисекунду", [])).rejects.toMatchObject({ code: "CONFLICT" })
        expect(await loadRow()).toEqual(second)
        expect(await load()).toEqual(before)
      } finally {
        vi.useRealTimers()
      }
    })

    it(`${entityType}: a missing or non-Date version cannot bypass protection`, async () => {
      const { load, update } = await fixture("required version")
      const before = await load()
      for (const invalid of [undefined, null, "2026-12-01T00:00:00.000Z"]) {
        await expect(update(invalid as unknown as Date, "Без версии", [])).rejects.toMatchObject({ code: "BAD_REQUEST" })
        expect(await load()).toEqual(before)
      }
    })
  }
})

describe("customFields.update: сужение SELECT чистит значения у всех сущностей (V39)", () => {
  it("компания и контакт не хранят выпавший вариант", async () => {
    const admin = makeCaller("ADMIN")
    const companyField = await admin.customFields.create({
      entityType: "COMPANY",
      label: "Статус клиента",
      type: "SELECT",
      options: ["Активный", "Спящий"],
    })
    const contactField = await admin.customFields.create({
      entityType: "CONTACT",
      label: "Канал связи",
      type: "SELECT",
      options: ["Телефон", "Email"],
    })
    const company = await admin.companies.create({
      name: "ООО Сужение",
      fields: [{ fieldId: companyField.id, value: "Спящий" }],
    })
    const contact = await admin.contacts.create({
      firstName: "Сужение",
      fields: [{ fieldId: contactField.id, value: "Email" }],
    })

    await admin.customFields.update({ id: companyField.id, options: ["Активный"] })
    await admin.customFields.update({ id: contactField.id, options: ["Телефон"] })

    const loadedCompany = await admin.companies.getById({ id: company.id })
    const loadedContact = await admin.contacts.getById({ id: contact.id })
    expect(loadedCompany?.customFields).toHaveLength(0)
    expect(loadedContact?.customFields).toHaveLength(0)
    expect(await prisma.companyFieldValue.count({ where: { fieldId: companyField.id } })).toBe(0)
    expect(await prisma.contactFieldValue.count({ where: { fieldId: contactField.id } })).toBe(0)
  })
})
