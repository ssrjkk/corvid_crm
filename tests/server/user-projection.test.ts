import { beforeAll, describe, expect, it } from "vitest"
import { prisma } from "@/lib/prisma"
import { makeCaller, resetDb, seedAuthor, seedCompany, seedStages } from "../helpers"

/**
 * Волна D/F, продолжение: карточки и лента не должны возить целый ряд
 * пользователя. `include: { user: true }` / `owner: true` приносят роль,
 * отметку об отключении, `emailVerified`, id аккаунтов и сессий — это данные
 * административного списка `users.list`, а не содержимое таймлайна сделки.
 *
 * Проверка намеренно сравнивает МНОЖЕСТВО ключей, а не отсутствие одного поля:
 * добавление `role: true` в проекцию тогда краснит тест, а не молча проходит.
 */

const AUTHOR_KEYS = ["id", "name"]
const OWNER_KEYS = ["email", "id", "name"]

function keySet(row: unknown, what: string): string[] {
  expect(row, `${what}: проекция пропала из ответа`).toBeTruthy()
  return Object.keys(row as object).sort()
}

let dealId: string
let companyId: string
let contactId: string
let authorId: string

beforeAll(async () => {
  await resetDb()
  const author = await seedAuthor()
  authorId = author.id
  await seedStages()
  const company = await seedCompany()
  companyId = company.id
  const admin = makeCaller("ADMIN")
  const contact = await admin.contacts.create({
    firstName: "Автор",
    lastName: "Заметок",
    companyId,
    email: "author@example.com",
  })
  contactId = contact.id
  dealId = (await admin.deals.create({ title: "Сделка с ответственным", companyId })).id

  // Владелец в приложении назначается только сидом демо-данных
  // (`scripts/seed-demo.mjs:150`), поэтому проставляем его напрямую — состояние
  // достижимое, просто не через форму.
  await prisma.deal.update({ where: { id: dealId }, data: { ownerId: authorId } })

  await admin.activities.create({
    content: "Заметка на сделке",
    dealId,
    contactId,
  })
})

describe("проекции пользователя в чужих списках", () => {
  it("лента активностей отдаёт автора поимённо, без служебных колонок", async () => {
    const page = await makeCaller("VIEWER").activities.getAll()
    expect(page.items.length).toBeGreaterThan(0)
    for (const activity of page.items) {
      expect(keySet(activity.user, "activity.user")).toEqual(AUTHOR_KEYS)
    }
  })

  it("список сделок отдаёт владельца в трёх полях", async () => {
    const page = await makeCaller("VIEWER").deals.getAll()
    const deal = page.items.find((row) => row.id === dealId)
    expect(keySet(deal?.owner, "deals.getAll owner")).toEqual(OWNER_KEYS)
  })

  it("карточка сделки: ни владелец целиком, ни автор ленты", async () => {
    const deal = await makeCaller("VIEWER").deals.getById({ id: dealId })
    expect(keySet(deal?.owner, "deals.getById owner")).toEqual(OWNER_KEYS)
    expect(deal?.activities.length).toBeGreaterThan(0)
    for (const activity of deal?.activities ?? []) {
      expect(keySet(activity.user, "deal.activities.user")).toEqual(AUTHOR_KEYS)
    }
  })

  it("карточка компании: таймлайн не возит почтовый ящик автора", async () => {
    const company = await makeCaller("VIEWER").companies.getById({ id: companyId })
    expect(company?.activities.length).toBeGreaterThan(0)
    for (const activity of company?.activities ?? []) {
      expect(keySet(activity.user, "company.activities.user")).toEqual(AUTHOR_KEYS)
    }
  })

  it("карточка контакта: та же граница", async () => {
    const contact = await makeCaller("VIEWER").contacts.getById({ id: contactId })
    expect(contact?.activities.length).toBeGreaterThan(0)
    for (const activity of contact?.activities ?? []) {
      expect(keySet(activity.user, "contact.activities.user")).toEqual(AUTHOR_KEYS)
    }
  })

  it("справочник исполнителей остаётся уже карточки сделки", async () => {
    const directory = await makeCaller("MANAGER").users.assignable()
    const row = directory.items.find((user) => user.id === authorId)
    expect(keySet(row, "users.assignable")).toEqual(AUTHOR_KEYS)
  })
})
