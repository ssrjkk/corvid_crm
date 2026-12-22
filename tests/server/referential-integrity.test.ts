import { beforeEach, describe, expect, it } from "vitest"
import { prisma } from "@/lib/prisma"
import { makeCaller, resetDb, seedAuthor, seedStages } from "../helpers"

/**
 * P2.3: инварианты ссылочной целостности.
 *
 * `PRAGMA foreign_key_check` ловит любую осиротевшую строку разом: отдельный
 * тест на каждую FK пропустил бы связь, о которой никто не вспомнил, а этот
 * гейт видит всё, что объявлено в схеме. Рядом проверяются конкретные поля:
 * «сирот нет» ещё не значит «ссылка отвязана, как задумано» (SetNull против
 * Cascade — разные обещания).
 */

beforeEach(async () => {
  await resetDb()
  await seedAuthor()
  await seedStages()
})

async function expectNoOrphans() {
  expect(await prisma.$queryRawUnsafe("PRAGMA foreign_key_check")).toEqual([])
}

describe("удаление компании", () => {
  it("отвязывает контакты, сделки и счета и не оставляет сирот", async () => {
    const admin = makeCaller("ADMIN")
    const company = await admin.companies.create({ name: "ООО Граница" })
    const contact = await admin.contacts.create({ firstName: "Пётр", companyId: company.id })
    const deal = await admin.deals.create({ title: "Сделка компании", companyId: company.id })
    const invoice = await admin.invoices.create({
      companyId: company.id,
      items: [{ name: "Работа", qty: 1, price: 100 }],
    })

    await admin.companies.delete({ id: company.id })

    await expectNoOrphans()
    expect(await prisma.company.findUnique({ where: { id: company.id } })).toBeNull()
    expect((await prisma.contact.findUniqueOrThrow({ where: { id: contact.id } })).companyId).toBeNull()
    expect((await prisma.deal.findUniqueOrThrow({ where: { id: deal.id } })).companyId).toBeNull()
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).companyId).toBeNull()
  })
})

describe("удаление контакта", () => {
  it("отвязывает сделки, счета и конвертированную заявку, не оставляя сирот", async () => {
    const admin = makeCaller("ADMIN")
    const contact = await admin.contacts.create({ firstName: "Анна" })
    const deal = await admin.deals.create({ title: "Сделка контакта", contactId: contact.id })
    const invoice = await admin.invoices.create({
      contactId: contact.id,
      items: [{ name: "Работа", qty: 1, price: 100 }],
    })
    const lead = await admin.leads.create({ name: "Анна", email: "anna@example.com" })
    await admin.leads.convert({ id: lead.id })
    const converted = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })
    expect(converted.contactId).not.toBeNull()

    await admin.contacts.delete({ id: contact.id })
    // Конверсия создала СВОЙ контакт: второй delete нужен, чтобы проверить
    // SetNull именно на связи заявки, а не на чужой строке.
    await admin.contacts.delete({ id: converted.contactId! })

    await expectNoOrphans()
    expect((await prisma.deal.findUniqueOrThrow({ where: { id: deal.id } })).contactId).toBeNull()
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).contactId).toBeNull()
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).contactId).toBeNull()
  })
})

describe("удаление сделки", () => {
  it("счёт переживает удаление сделки, но отвязан, и сирот нет", async () => {
    const admin = makeCaller("ADMIN")
    const deal = await admin.deals.create({ title: "Удаляемая сделка" })
    const invoice = await admin.invoices.create({
      dealId: deal.id,
      items: [{ name: "Работа", qty: 1, price: 100 }],
    })

    await admin.deals.delete({ id: deal.id })

    await expectNoOrphans()
    // Контракт схемы: Invoice.dealId — SET NULL, счёт остаётся документом.
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).dealId).toBeNull()
  })
})

const KINDS = ["OPEN", "WON", "LOST"] as const

describe("статус сделки следует типу этапа", () => {
  // Все девять переходов, а не несколько примеров: статус и closedAt обязаны
  // быть функцией типа этапа и прежнего состояния, а не удачного порядка тестов.
  it.each(KINDS.flatMap((from) => KINDS.map((to) => [from, to] as const)))(
    "%s -> %s: статус и closedAt",
    async (from, to) => {
      const admin = makeCaller("ADMIN")
      const fromStage = await admin.pipeline.createStage({ name: `Из ${from}`, kind: from })
      const toStage = await admin.pipeline.createStage({ name: `В ${to}`, kind: to })
      const deal = await admin.deals.create({ title: "Переход", stageId: fromStage.id })
      expect(deal.status).toBe(from)
      expect(deal.closedAt === null).toBe(from === "OPEN")

      const moved = await admin.deals.updateStage({ id: deal.id, stageId: toStage.id })
      expect(moved.status).toBe(to)
      // Возврат в OPEN обязан очищать closedAt, иначе «открытая» сделка
      // останется с датой закрытия.
      expect(moved.closedAt === null).toBe(to === "OPEN")
      const reloaded = await prisma.deal.findUniqueOrThrow({ where: { id: deal.id } })
      expect(reloaded.status).toBe(to)
      expect(reloaded.closedAt?.getTime() ?? null).toBe(moved.closedAt?.getTime() ?? null)
    }
  )
})
