import { beforeAll, describe, expect, it } from "vitest"
import { prisma } from "@/lib/prisma"
import { prismaErrorToTRPC } from "@/server/prisma-error"
import { makeCaller, resetDb, seedAuthor, seedCompany, seedStages } from "../helpers"

/**
 * Контракт «записи нет / связанной записи нет».
 *
 * Живой замер (production-сервер, `POST /api/trpc/deals.update` с несуществующим
 * id) давал `{"code":"INTERNAL_SERVER_ERROR","httpStatus":500}` на шести путях
 * сразу: deals.update, deals.delete, companies.update, tasks.create с чужим
 * dealId, activities.create с чужим dealId, invoices.updateStatus. 500 говорит
 * клиенту «попробуй ещё раз», хотя повтор ничего не меняет: запись удалена.
 * UI на таком коде показывает тост «Внутренняя ошибка сервера» — пользователь
 * не понимает, что он кликнул по устаревшей вкладке.
 *
 * Правка — единый маппинг кодов Prisma (P2025 → NOT_FOUND, P2003/P2014 →
 * BAD_REQUEST, P2002 → CONFLICT) в middleware: чинит разом все процедуры,
 * вместо шести копий `if (!row) throw`.
 */

const STALE = "cm0000000000000000000zz"

beforeAll(async () => {
  await resetDb()
  await seedAuthor()
  await seedStages()
  await seedCompany()
})

describe("чужой/несуществующий id — ожидаемый исход, а не сбой сервера", () => {
  it("update/delete по удалённой записи → NOT_FOUND", async () => {
    const caller = makeCaller("ADMIN")
    const cases: Array<Promise<unknown>> = [
      caller.deals.update({ id: STALE, expectedUpdatedAt: new Date(0), title: "Х" }),
      caller.deals.delete({ id: STALE }),
      caller.companies.update({ id: STALE, expectedUpdatedAt: new Date(0), name: "Х" }),
      caller.contacts.update({ id: STALE, expectedUpdatedAt: new Date(0), firstName: "Х" }),
      caller.invoices.updateStatus({ id: STALE, status: "SENT" }),
    ]
    const codes = await Promise.all(
      cases.map((p) => p.then(() => "RESOLVED", (e: { code?: string }) => e?.code)),
    )
    expect(codes).toEqual(["NOT_FOUND", "NOT_FOUND", "NOT_FOUND", "NOT_FOUND", "NOT_FOUND"])
  })

  it("ссылка на несуществующую связанную запись → BAD_REQUEST", async () => {
    const caller = makeCaller("ADMIN")
    const cases: Array<Promise<unknown>> = [
      caller.tasks.create({ title: "Задача", dealId: STALE }),
      caller.activities.create({ title: "Заметка", content: "Текст", dealId: STALE }),
      caller.deals.create({ title: "Сделка", companyId: STALE }),
    ]
    const codes = await Promise.all(
      cases.map((p) => p.then(() => "RESOLVED", (e: { code?: string }) => e?.code)),
    )
    expect(codes).toEqual(["BAD_REQUEST", "BAD_REQUEST", "BAD_REQUEST"])
  })

  it("сообщение остаётся по-русски и без технических деталей", async () => {
    const caller = makeCaller("ADMIN")
    const error = await caller.deals.delete({ id: STALE }).then(
      () => null,
      (e: Error) => e,
    )
    expect(error?.message).toBeTruthy()
    expect(error?.message).toMatch(/[а-яё]/i)
    for (const leak of ["PrismaClient", "Foreign key", "SQLITE", "P2025", "stack"]) {
      expect(error?.message, leak).not.toContain(leak)
    }
  })

  it("каскад: удаление компании, на которую ссылается сделка, не даёт 500", async () => {
    // Замер H1 показал, что FK-каскад работает; проверяем контракт на живом
    // сценарии «вкладка устарела»: удаляем компанию и пишем сделку на неё.
    const caller = makeCaller("ADMIN")
    const company = await caller.companies.create({ name: "ООО Временная" })
    await prisma.company.delete({ where: { id: company.id } })
    await expect(caller.deals.create({ title: "Сделка без компании", companyId: company.id })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    })
  })
})

describe("маппинг кодов Prisma — чистая функция", () => {
  it("известные коды получают контрактные коды tRPC", () => {
    expect(prismaErrorToTRPC({ code: "P2025" })?.code).toBe("NOT_FOUND")
    expect(prismaErrorToTRPC({ code: "P2003" })?.code).toBe("BAD_REQUEST")
    expect(prismaErrorToTRPC({ code: "P2014" })?.code).toBe("BAD_REQUEST")
    expect(prismaErrorToTRPC({ code: "P2002" })?.code).toBe("CONFLICT")
  })

  it("всё остальное не трогается: чужая ошибка обязана остаться INTERNAL", () => {
    // Иначе маппер превратит настоящую аварию в «запись не найдена» и скроет
    // причину из лога — худший из возможных исходов для диагностики.
    expect(prismaErrorToTRPC(new Error("disk on fire"))).toBeNull()
    expect(prismaErrorToTRPC({ code: "P1001" })).toBeNull()
    expect(prismaErrorToTRPC(null)).toBeNull()
    expect(prismaErrorToTRPC("string")).toBeNull()
  })

  it("duck-typing по code устойчив к форме ошибки Prisma", () => {
    // Prisma вешает code на сам объект ошибки; у обёрнутой причины его быть не
    // должно — иначе мы перепутаем «запись не найдена» с тем, что внутри.
    expect(prismaErrorToTRPC({ code: "P2025", meta: { target: "Deal" } })?.code).toBe("NOT_FOUND")
    expect(prismaErrorToTRPC({ message: "P2025 в тексте" })).toBeNull()
  })

  it("обёртка tRPC не прячет код: причина разбирается", () => {
    // Именно в этой форме ошибка доходит до middleware — проверено прогоном.
    const wrapped = Object.assign(new Error("Внутренняя ошибка"), {
      name: "TRPCError",
      code: "INTERNAL_SERVER_ERROR",
      cause: Object.assign(new Error(""), { name: "PrismaClientKnownRequestError", code: "P2025" }),
    })
    expect(prismaErrorToTRPC(wrapped)?.code).toBe("NOT_FOUND")
    // А INTERNAL без причины-Prisma остаётся INTERNAL.
    expect(prismaErrorToTRPC(Object.assign(new Error("x"), { code: "INTERNAL_SERVER_ERROR" }))).toBeNull()
  })
})
