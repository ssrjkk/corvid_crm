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
    const list = await caller.leads.getAll()
    expect(list.length).toBeGreaterThan(0)
    const found = list.find((l) => l.name === "Ирина Соколова")
    expect(found?.deal?.title).toBe("Сделка из лида")
    expect(found?.deal).toBeTruthy()
    expect(found?.contact).toBeNull()
  })

  it("VIEWER читает список (это query, не mutation)", async () => {
    const caller = makeCaller("VIEWER")
    const list = await caller.leads.getAll()
    expect(Array.isArray(list)).toBe(true)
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
})
