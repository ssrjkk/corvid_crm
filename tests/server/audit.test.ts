import { beforeEach, describe, expect, it } from "vitest"
import { prisma } from "@/lib/prisma"
import { makeCaller, resetDb, seedAuthor } from "../helpers"

/**
 * P1: append-only журнал действий.
 *
 * Контракт проверяется по базе, а не по ответу процедуры: запись обязана
 * существовать ровно в одном экземпляре после успешной мутации, отсутствовать
 * после отказа и не содержать секретов.
 */
beforeEach(async () => {
  await resetDb()
  await seedAuthor()
})

async function entries() {
  return prisma.auditLog.findMany({ orderBy: [{ createdAt: "desc" }, { id: "desc" }] })
}

describe("аудит: запись в транзакции мутации", () => {
  it("удаление компании оставляет ровно одну запись с безопасным снимком", async () => {
    const admin = makeCaller("ADMIN")
    const company = await admin.companies.create({ name: "ООО След", email: "trace@example.com" })

    await admin.companies.delete({ id: company.id })

    const rows = await entries()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      action: "company.delete",
      entityType: "Company",
      entityId: company.id,
      actorId: "test-user",
    })
    expect(rows[0].before).toMatchObject({ name: "ООО След", email: "trace@example.com" })
    expect(rows[0].after).toBeNull()
  })

  it("несуществующая запись: отказ мутации не оставляет следа", async () => {
    await expect(
      makeCaller("ADMIN").deals.delete({ id: "cm0000000000000000000zz" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" })
    expect(await entries()).toHaveLength(0)
  })

  it("запрещённое удаление (выставленный счёт) не пишет журнал", async () => {
    const admin = makeCaller("ADMIN")
    const invoice = await admin.invoices.create({
      items: [{ name: "Работа", qty: 1, price: 100 }],
    })
    await admin.invoices.updateStatus({ id: invoice.id, status: "SENT" })

    await expect(admin.invoices.delete({ id: invoice.id })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    })
    expect(await entries()).toHaveLength(0)
  })

  it("одна мутация — одна запись, а не дубль", async () => {
    const admin = makeCaller("ADMIN")
    const first = await admin.companies.create({ name: "Первая" })
    const second = await admin.companies.create({ name: "Вторая" })
    await admin.companies.delete({ id: first.id })
    await admin.companies.delete({ id: second.id })
    expect(await entries()).toHaveLength(2)
  })
})

describe("аудит: секреты не попадают в журнал", () => {
  it("создание сотрудника хранит email и роль, но не пароль и не хеш", async () => {
    const password = "SuperSecret123!"
    const admin = makeCaller("ADMIN")
    const created = await admin.users.create({
      name: "Новый",
      email: "new@example.com",
      password,
      role: "MANAGER",
    })

    const rows = await entries()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      action: "user.create",
      entityType: "User",
      entityId: created.id,
    })
    const serialized = JSON.stringify(rows[0].after)
    expect(serialized).toContain("new@example.com")
    expect(serialized).not.toContain(password)
    expect(serialized.toLowerCase()).not.toContain("password")
    const account = await prisma.account.findFirstOrThrow({ where: { userId: created.id } })
    expect(serialized).not.toContain(account.password!)
  })

  it("сброс пароля пишет только факт и число отозванных сессий", async () => {
    const admin = makeCaller("ADMIN")
    const target = await admin.users.create({
      name: "Сотрудник",
      email: "target@example.com",
      password: "OldPassword123",
    })
    await prisma.auditLog.deleteMany()

    const newPassword = "NewPassword456"
    await admin.users.resetPassword({ id: target.id, password: newPassword })

    const rows = await entries()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      action: "user.password_reset",
      entityId: target.id,
    })
    const serialized = JSON.stringify(rows[0].after)
    expect(serialized).not.toContain(newPassword)
    expect(serialized).not.toContain("password")
  })
})

describe("audit.list: только ADMIN и честная пагинация", () => {
  it("VIEWER и MANAGER получают FORBIDDEN, аноним — UNAUTHORIZED", async () => {
    await expect(makeCaller("VIEWER").audit.list()).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(makeCaller("MANAGER").audit.list()).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(makeCaller("ANON").audit.list()).rejects.toMatchObject({ code: "UNAUTHORIZED" })
  })

  it("total и окно совпадают с записями, порядок — новые первыми", async () => {
    const admin = makeCaller("ADMIN")
    for (const email of ["a@example.com", "b@example.com", "c@example.com"]) {
      await admin.users.create({ name: email, email, password: "StrongPass123" })
    }

    const first = await admin.audit.list({ take: 2, skip: 0 })
    expect(first.total).toBe(3)
    expect(first.limit).toBe(2)
    expect(first.offset).toBe(0)
    expect(first.items).toHaveLength(2)
    expect(first.items.map((row) => row.action)).toEqual(["user.create", "user.create"])

    const second = await admin.audit.list({ take: 2, skip: 2 })
    expect(second.total).toBe(3)
    expect(second.items).toHaveLength(1)
    const ids = new Set([...first.items, ...second.items].map((row) => row.id))
    expect(ids.size).toBe(3)
  })

  it("просроченный skip возвращает последнюю законную страницу, а не пустоту", async () => {
    const admin = makeCaller("ADMIN")
    await admin.users.create({ name: "Один", email: "one@example.com", password: "StrongPass123" })
    const page = await admin.audit.list({ take: 10, skip: 200 })
    expect(page.total).toBe(1)
    expect(page.offset).toBe(0)
    expect(page.items).toHaveLength(1)
  })
})
