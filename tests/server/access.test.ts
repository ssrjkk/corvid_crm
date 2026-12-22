import { beforeAll, describe, expect, it } from "vitest"
import { prisma } from "@/lib/prisma"
import { makeCaller, resetDb, seedAuthor, seedStages } from "../helpers"

beforeAll(async () => {
  await resetDb()
  // Сессия в живой установке всегда указывает на существующего пользователя;
  // аудит-лог ссылается на актора внешним ключом, поэтому тест воспроизводит
  // это же инвариантное состояние.
  await seedAuthor()
})

describe("Контроль доступа", () => {
  it("без сессии любой вызов отклоняется с UNAUTHORIZED", async () => {
    const caller = makeCaller("ANON")
    await expect(caller.deals.getAll()).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    await expect(caller.invoices.getAll()).rejects.toMatchObject({ code: "UNAUTHORIZED" })
  })

  it("VIEWER может читать, но не может писать", async () => {
    await seedStages()
    const deal = await makeCaller("ADMIN").deals.create({ title: "Сделка для чтения" })
    const viewer = makeCaller("VIEWER")
    // « Defined» пропускала и пустой массив, и список чужого фильтра: «может
    // читать» означает, что строка админа до зрителя дошла.
    const page = await viewer.deals.getAll()
    expect(page.items.map((row) => row.id)).toContain(deal.id)
    await expect(
      viewer.deals.create({ title: "Сделка зрителя" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
  })

  it("MANAGER может создавать, но не может удалять", async () => {
    const manager = makeCaller("MANAGER")
    const deal = await manager.deals.create({ title: "Сделка менеджера" })
    await expect(manager.deals.delete({ id: deal.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
  })

  it("ADMIN удаляет свободно", async () => {
    const admin = makeCaller("ADMIN")
    const deal = await admin.deals.create({ title: "Сделка админа" })
    const removed = await admin.deals.delete({ id: deal.id })
    expect(removed.id).toBe(deal.id)
    // Контракт «удалено», а не «вызов завершился»: delete, оставивший строку,
    // прошёл бы зелёным, а список на экране продолжал бы её показывать.
    expect(await prisma.deal.count({ where: { id: deal.id } })).toBe(0)
  })
})
