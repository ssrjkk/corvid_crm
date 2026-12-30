import { beforeAll, describe, expect, it } from "vitest"
import { makeCaller, resetDb, seedCompany, seedStages } from "../helpers"
import { prisma } from "@/lib/prisma"

let companyId: string
let dealId: string

beforeAll(async () => {
  await resetDb()
  await seedStages()
  companyId = (await seedCompany()).id
  const stage = await prisma.pipelineStage.findFirstOrThrow()
  dealId = (
    await prisma.deal.create({
      data: { title: "Сделка из лида", companyId, stageId: stage.id },
    })
  ).id
})

async function seedLead(overrides: Partial<{ name: string; status: string }> = {}) {
  return prisma.lead.create({
    data: {
      sourceEventId: `sub-${Math.random().toString(36).slice(2)}`,
      name: overrides.name ?? "Ирина Соколова",
      email: "irina@romashka.studio",
      message: "Нужен редизайн лендинга.",
      status: (overrides.status ?? "NEW") as never,
      dealId,
      contactId: null,
    },
  })
}

describe("leads.getAll", () => {
  it("возвращает лиды со связями, новые первыми", async () => {
    const caller = makeCaller("ADMIN")
    await seedLead()
    const page = await caller.leads.getAll()
    // W4: `getAll` отдаёт страницу, а не весь массив; `total` — по всей таблице,
    // иначе счётчик на экране соврал бы над обрезанным списком.
    expect(page.items.length).toBeGreaterThan(0)
    expect(page.total).toBe(await prisma.lead.count())
    expect(page.items.length).toBeLessThanOrEqual(page.limit)
    const found = page.items.find((l) => l.name === "Ирина Соколова")
    expect(found?.deal?.title).toBe("Сделка из лида")
    expect(found?.deal).toBeTruthy()
    expect(found?.contact).toBeNull()
  })

  it("VIEWER читает список (это query, не mutation)", async () => {
    const caller = makeCaller("VIEWER")
    const page = await caller.leads.getAll()
    expect(Array.isArray(page.items)).toBe(true)
  })
})

describe("leads.setStatus", () => {
  it("меняет статус лида", async () => {
    const caller = makeCaller("ADMIN")
    const lead = await seedLead()
    const updated = await caller.leads.setStatus({ id: lead.id, status: "QUALIFIED" })
    expect(updated.status).toBe("QUALIFIED")
    expect(await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } }).then((l) => l.status)).toBe(
      "QUALIFIED"
    )
  })

  it("VIEWER не может менять статус", async () => {
    const caller = makeCaller("VIEWER")
    const lead = await seedLead()
    await expect(
      caller.leads.setStatus({ id: lead.id, status: "QUALIFIED" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
  })

  it("несуществующий статус — BAD_REQUEST с русской локалью, а не EN", async () => {
    const caller = makeCaller("ADMIN")
    await expect(
      caller.leads.setStatus({ id: "x", status: "POCHTA" as never })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })
    try {
      await caller.leads.setStatus({ id: "x", status: "POCHTA" as never })
    } catch (e) {
      // Точная формулировка живёт в zod-ru; здесь фиксируем только «не английская».
      expect(String((e as { message: string }).message)).not.toMatch(/expected|received/i)
    }
  })

  it("CONVERTED нельзя поставить вручную — только конвертацией", async () => {
    const caller = makeCaller("ADMIN")
    const lead = await seedLead()
    await expect(
      caller.leads.setStatus({ id: lead.id, status: "CONVERTED" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })
    expect(await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } }).then((l) => l.status)).toBe(
      "NEW"
    )
  })

  it("конвертированную заявку нельзя вернуть в работу", async () => {
    const caller = makeCaller("ADMIN")
    const lead = await seedIntake()
    await caller.leads.convert({ id: lead.id })

    await expect(
      caller.leads.setStatus({ id: lead.id, status: "QUALIFIED" })
    ).rejects.toMatchObject({ code: "CONFLICT" })
    const stored = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })
    expect(stored.status).toBe("CONVERTED")
    expect(stored.contactId).not.toBeNull()
    expect(stored.dealId).not.toBeNull()

    // onDelete: SetNull обнуляет ссылки; CONVERTED без обеих записей — уже не
    // конверсия, и вернуть заявку в работу обязано быть можно. Иначе e2e-очистка
    // и владелец, удаливший контакт и сделку, застряли бы навсегда.
    await prisma.deal.delete({ where: { id: stored.dealId! } })
    await prisma.contact.delete({ where: { id: stored.contactId! } })
    const reopened = await caller.leads.setStatus({ id: lead.id, status: "NEW" })
    expect(reopened.status).toBe("NEW")
    expect(reopened.contactId).toBeNull()
    expect(reopened.dealId).toBeNull()
  })
})

/** Заявка без следов конвертации — чистый вход для leads.convert. */
async function seedIntake(overrides: Partial<{ name: string; email: string; phone: string; message: string; status: string }> = {}) {
  return prisma.lead.create({
    data: {
      name: overrides.name ?? "Ирина Соколова",
      email: overrides.email ?? `irina-${Math.random().toString(36).slice(2)}@romashka.studio`,
      phone: overrides.phone ?? "+7 926 555-31-22",
      message: overrides.message ?? "Нужен редизайн лендинга.",
      status: (overrides.status ?? "NEW") as never,
    },
  })
}

describe("leads.create", () => {
  it("ручная заявка появляется в списке новой и без sourceEventId", async () => {
    const caller = makeCaller("ADMIN")
    const lead = await caller.leads.create({
      name: "Пётр Первый",
      email: "petr@example.ru",
      message: "Нужен сайт-визитка",
    })
    expect(lead.status).toBe("NEW")
    expect(lead.sourceEventId).toBeNull()
    const page = await caller.leads.getAll()
    expect(page.items.find((l) => l.id === lead.id)?.name).toBe("Пётр Первый")
  })

  it("пустая форма отклоняется и не пишет строку", async () => {
    const caller = makeCaller("ADMIN")
    const before = await prisma.lead.count()
    let message = ""
    await caller.leads
      .create({ name: "   ", email: "", message: "" })
      .catch((e: { message: string }) => {
        message = e.message
      })
    expect(await prisma.lead.count(), "заявка всё равно записана").toBe(before)
    // Русская формулировка refine, а не английский дефолт zod.
    expect(message).toMatch(/хотя бы/)
  })

  it("кривой e-mail — BAD_REQUEST", async () => {
    const caller = makeCaller("ADMIN")
    await expect(caller.leads.create({ name: "Без почты", email: "not-an-email" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    })
  })

  it("VIEWER не может заводить заявки", async () => {
    const caller = makeCaller("VIEWER")
    await expect(caller.leads.create({ name: "Зритель" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
  })
})

describe("leads.convert", () => {
  it("создаёт контакт и сделку на первом этапе и связывает их с лидом", async () => {
    const caller = makeCaller("ADMIN")
    const lead = await seedIntake()
    const firstStage = await prisma.pipelineStage.findFirstOrThrow({ orderBy: { order: "asc" } })

    const converted = await caller.leads.convert({ id: lead.id })

    expect(converted.status).toBe("CONVERTED")
    expect(converted.contact?.firstName).toBe("Ирина")
    expect(converted.contact?.lastName).toBe("Соколова")
    expect(converted.contact?.email).toBe(lead.email)
    expect(converted.contact?.phone).toBe("+7 926 555-31-22")
    expect(converted.deal?.title).toBe("Заявка: Ирина Соколова")
    expect(converted.deal?.stageId).toBe(firstStage.id)
    expect(converted.deal?.contactId).toBe(converted.contact?.id)
    expect(converted.deal?.description).toBe("Нужен редизайн лендинга.")

    // Связь обязана жить в базе, а не только в ответе мутации.
    const stored = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })
    expect(stored.contactId).toBe(converted.contact?.id)
    expect(stored.dealId).toBe(converted.deal?.id)
    const contact = await prisma.contact.findUniqueOrThrow({
      where: { id: converted.contact!.id },
      include: { deals: true },
    })
    expect(contact.deals.map((d) => d.id)).toContain(converted.deal?.id)
  })

  it("заявка без имени получает контакт из e-mail, а не падает", async () => {
    const caller = makeCaller("ADMIN")
    const lead = await seedIntake({ name: "", email: "zolotoy@example.ru" })
    const converted = await caller.leads.convert({ id: lead.id })
    expect(converted.contact?.firstName).toBe("zolotoy")
    expect(converted.contact?.lastName).toBeNull()
  })

  it("второй клик — CONFLICT, вторая сделка не появляется", async () => {
    const caller = makeCaller("ADMIN")
    // Заявка без e-mail: иначе отказ обеспечивался бы только дедупом контакта,
    // и гейт статуса можно было бы удалить, не заметив этого (мутация M20).
    const lead = await seedIntake({ email: "" })
    await caller.leads.convert({ id: lead.id })
    const deals = await prisma.deal.count()
    const contacts = await prisma.contact.count()

    await expect(caller.leads.convert({ id: lead.id })).rejects.toMatchObject({ code: "CONFLICT" })

    expect(await prisma.deal.count(), "повторная конвертация породила сделку").toBe(deals)
    expect(await prisma.contact.count(), "повторная конвертация породила контакт").toBe(contacts)
  })

  it("дубль контакта по e-mail — CONFLICT и ни одной новой записи", async () => {
    const caller = makeCaller("ADMIN")
    await prisma.contact.create({ data: { firstName: "Двойник", email: "dup@example.ru" } })
    const lead = await seedIntake({ name: "Двойник", email: "dup@example.ru" })
    const deals = await prisma.deal.count()
    const contacts = await prisma.contact.count()

    await expect(caller.leads.convert({ id: lead.id })).rejects.toMatchObject({ code: "CONFLICT" })

    expect(await prisma.deal.count()).toBe(deals)
    expect(await prisma.contact.count()).toBe(contacts)
    // Отказ не должен «съесть» заявку: она остаётся NEW и конвертируется потом.
    const stored = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })
    expect(stored.status).toBe("NEW")
    expect(stored.contactId).toBeNull()
    expect(stored.dealId).toBeNull()
  })

  it("дубль ловится и когда в заявке e-mail в другом регистре", async () => {
    const caller = makeCaller("ADMIN")
    await prisma.contact.create({ data: { firstName: "Регистр", email: "irina@mail.ru" } })
    const lead = await seedIntake({ name: "Регистр", email: "IRINA@Mail.RU" })
    await expect(caller.leads.convert({ id: lead.id })).rejects.toMatchObject({ code: "CONFLICT" })
    expect(await prisma.deal.findFirst({ where: { title: "Заявка: Регистр" } })).toBeNull()
  })

  it("rejects a duplicate when the stored contact uses a different case", async () => {
    const caller = makeCaller("ADMIN")
    await prisma.contact.create({ data: { firstName: "Existing", email: "MiXeD@Example.Local" } })
    const lead = await seedIntake({ name: "Repeat", email: "mixed@example.local" })
    const deals = await prisma.deal.count()
    const contacts = await prisma.contact.count()
    await expect(caller.leads.convert({ id: lead.id })).rejects.toMatchObject({ code: "CONFLICT" })
    expect(await prisma.deal.count()).toBe(deals)
    expect(await prisma.contact.count()).toBe(contacts)
    expect(await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).toMatchObject({
      status: "NEW", contactId: null, dealId: null,
    })
  })

  it("отклонённая заявка не конвертируется", async () => {
    const caller = makeCaller("ADMIN")
    const lead = await seedIntake({ status: "LOST" })
    await expect(caller.leads.convert({ id: lead.id })).rejects.toMatchObject({ code: "BAD_REQUEST" })
  })

  it("лид с уже привязанной сделкой не порождает дубль", async () => {
    const caller = makeCaller("ADMIN")
    const lead = await seedLead()
    await expect(caller.leads.convert({ id: lead.id })).rejects.toMatchObject({ code: "CONFLICT" })
  })

  it("несуществующая заявка — NOT_FOUND", async () => {
    const caller = makeCaller("ADMIN")
    await expect(caller.leads.convert({ id: "net-takoy" })).rejects.toMatchObject({ code: "NOT_FOUND" })
  })

  it("VIEWER не может конвертировать", async () => {
    const caller = makeCaller("VIEWER")
    const lead = await seedIntake()
    await expect(caller.leads.convert({ id: lead.id })).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } }).then((l) => l.status)).toBe("NEW")
  })

  it("две одновременные конвертации дают ровно одну сделку и один контакт", async () => {
    const caller = makeCaller("ADMIN")
    const lead = await seedIntake({ email: "race@example.ru" })
    const deals = await prisma.deal.count()
    const contacts = await prisma.contact.count()

    // Проверка «уже конвертирован» до транзакции обещала бы защиту, которой
    // нет: оба запроса прочитали бы NEW. Захват условным updateMany внутри
    // транзакции — единственное место, где второй запрос обязан увидеть 0.
    const results = await Promise.allSettled([
      caller.leads.convert({ id: lead.id }),
      caller.leads.convert({ id: lead.id }),
    ])

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected"
    )
    expect(rejected).toHaveLength(1)
    expect(rejected[0].reason).toMatchObject({ code: "CONFLICT" })

    expect(await prisma.deal.count(), "гонка породила лишнюю сделку").toBe(deals + 1)
    expect(await prisma.contact.count(), "гонка породила лишний контакт").toBe(contacts + 1)
    const stored = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })
    expect(stored.status).toBe("CONVERTED")
    expect(stored.contactId).not.toBeNull()
    expect(stored.dealId).not.toBeNull()
  })

  it("WON-этап первым даёт сделке WON и closedAt, а не OPEN", async () => {
    const caller = makeCaller("ADMIN")
    const won = await prisma.pipelineStage.create({
      data: { name: "Сразу успех", kind: "WON", order: -1, color: "#000000" },
    })
    const lead = await seedIntake({ email: "won-stage@example.ru" })

    const converted = await caller.leads.convert({ id: lead.id })

    expect(converted.deal?.stageId).toBe(won.id)
    expect(converted.deal?.status).toBe("WON")
    expect(converted.deal?.closedAt).not.toBeNull()
  })
})
