import { beforeAll, describe, expect, it } from "vitest"
import { prisma } from "@/lib/prisma"
import { makeCaller, resetDb } from "../helpers"
import { isPastDateOnly, isoDateOnly } from "@/lib/labels"
import { invoiceTotal } from "@/lib/money"
import { InvoiceStatus } from "@/generated/prisma/client"

/**
 * Гейт W4.3: сводка страницы («Выставлено / Получено / Просрочено») обязана
 * сходиться с тем же правилом, по которому подсвечивается строка списка.
 *
 * Две независимые реализации одного факта:
 *  · сервер — `dueDate < cutoff`, cutoff собран из `isoDateOnly(now)`;
 *  · экран — `isPastDateOnly(dueDate, now)`, то есть «канонические сутки
 *    закончились».
 * Сверка на одном и том же наборе строк ловит и «просрочен сегодня», и
 * «считаем только страницу», и «смешиваем PAID/DRAFT в долг».
 *
 * Мутация M38a: заменить `lt: cutoff` на `lte: cutoff` — краснеет граница «срок
 * сегодня» (три теста, `expected 3 to be 2`). M38b: убрать фильтр статуса в
 * `count` — краснеет «PAID и черновик не долг» (`expected 4 to be 2`). M38c:
 * оставить в `groupBy` только SENT — краснеет сумма «Получено»
 * (`expected {} to deeply equal { RUB: 80000 }`). Обрезать сам `groupBy`
 * страницей нельзя: `take` в группировке этот адаптер отклоняет ошибкой
 * клиента, а не расхождением суммы, — проверено и потому не используется.
 */

const caller = makeCaller("ADMIN")

// Полдень: сутки ещё не кончились ни в каком поясе, поэтому `now` однозначен,
// и тест меряет правило просрочки, а не часовой пояс сборщика.
const now = new Date(Date.UTC(2026, 11, 15, 12, 0, 0))

function dayIso(offsetDays: number): string {
  const at = new Date(now)
  at.setUTCDate(at.getUTCDate() + offsetDays)
  return at.toISOString().slice(0, 10)
}

let overdueOld = ""
let overdueYesterday = ""
let dueToday = ""
let dueFuture = ""
let paidOverdue = ""
let draftOverdue = ""

beforeAll(async () => {
  await resetDb()
  const make = async (
    due: string,
    status: (typeof InvoiceStatus)[keyof typeof InvoiceStatus],
    items: { name: string; qty: number; price: number }[],
    currency = "RUB",
  ) => {
    const created = await caller.invoices.create({ dueDate: due, currency, items })
    await caller.invoices.updateStatus({ id: created.id, status })
    return created.id
  }
  overdueOld = await make(dayIso(-4), "SENT", [{ name: "Поддержка", qty: 3, price: 10000 }])
  overdueYesterday = await make(dayIso(-1), "SENT", [{ name: "Консультация", qty: 1, price: 25000 }])
  dueToday = await make(dayIso(0), "SENT", [{ name: "Срочно сегодня", qty: 1, price: 5000 }])
  dueFuture = await make(dayIso(2), "SENT", [{ name: "Аванс", qty: 1, price: 80000 }], "USD")
  paidOverdue = await make(dayIso(-9), "PAID", [{ name: "Тираж", qty: 2, price: 40000 }])
  draftOverdue = await make(dayIso(-30), "DRAFT", [{ name: "Черновик", qty: 1, price: 999999 }])
})

describe("просрочка: серверный cutoff = экранный день", () => {
  it("счётчик сводки совпадает с предикатом подсветки строки", async () => {
    const sent = await prisma.invoice.findMany({ where: { status: InvoiceStatus.SENT } })
    const byScreenRule = sent.filter((invoice) => isPastDateOnly(invoice.dueDate, now))
    const summary = await caller.invoices.summary({ overdueBefore: isoDateOnly(now) })
    expect(summary.overdue).toBe(byScreenRule.length)
    expect(summary.overdue).toBe(2)
    const ids = byScreenRule.map((invoice) => invoice.id).sort()
    expect(ids).toEqual([overdueOld, overdueYesterday].sort())
  })

  it("срок сегодня — ещё не долг, завтра — тем более", async () => {
    const summary = await caller.invoices.summary({ overdueBefore: isoDateOnly(now) })
    // Если `lt` заменить на `lte` (или cutoff собрать от полуночи сегодня), счётчик
    // станет 3: «сегодняшний» счёт попадёт в долг ровно в 00:00 его же суток.
    expect(summary.overdue).toBe(2)
    const today = await prisma.invoice.findUniqueOrThrow({ where: { id: dueToday } })
    expect(isPastDateOnly(today.dueDate, now)).toBe(false)
    expect(isPastDateOnly(today.dueDate, new Date(now.getTime() + 86_400_000))).toBe(true)
    const future = await prisma.invoice.findUniqueOrThrow({ where: { id: dueFuture } })
    expect(isPastDateOnly(future.dueDate, now)).toBe(false)
  })

  it("оплаченный и черновик не попадают в долг", async () => {
    const cutoff = new Date(`${isoDateOnly(now)}T00:00:00.000Z`)
    // Все счета с прошедшим сроком, независимо от статуса: их больше двух, и
    // именно эту разницу обязана убрать фильтрация по статусу.
    const anyStatusPastDue = await prisma.invoice.count({
      where: { dueDate: { lt: cutoff } },
    })
    expect(anyStatusPastDue).toBe(4)
    const summary = await caller.invoices.summary({ overdueBefore: isoDateOnly(now) })
    expect(summary.overdue).toBeLessThan(anyStatusPastDue)
    expect(summary.overdue).toBe(2)
    void paidOverdue
    void draftOverdue
  })
})

describe("деньги сводки считаются по таблице, а не по странице", () => {
  it("выставлено и получено — полные суммы в своих валютах", async () => {
    const summary = await caller.invoices.summary({ overdueBefore: isoDateOnly(now) })
    // Порядок задаёт `sumByCurrency` (по убыванию суммы), поэтому сравнивается
    // набор «валюта → сумма», а не сам массив: иначе гейт краснел бы от того,
    // что основная валюта оказалась меньше чужой.
    const asMap = (rows: { currency: string; total: number }[]) =>
      Object.fromEntries(rows.map((row) => [row.currency, row.total]))
    // «Выставлено» = все SENT: 10 000×3 + 25 000 + 5 000 в RUB и 80 000 в USD.
    expect(asMap(summary.issued)).toEqual({ RUB: 60000, USD: 80000 })
    expect(asMap(summary.received)).toEqual({ RUB: 80000 })
  })

  it("хранёный итог = invoiceTotal по позициям: список, печать и сводка — одно число", async () => {
    const invoices = await prisma.invoice.findMany({ include: { items: true } })
    expect(invoices.length).toBe(6)
    for (const invoice of invoices) {
      const recomputed = invoiceTotal(
        invoice.items.map((item) => ({ qty: Number(item.qty), price: Number(item.price) })),
      )
      expect(Number(invoice.total)).toBe(recomputed)
    }
  })

  it("нулевая позиция даёт нулевой итог, а не NaN в сводке", async () => {
    // Пустой счёт сервер отвергает (`invoiceItemsSchema.min(1)`), поэтому ноль
    // проверяется честной ценой 0: `total` обязан остаться числом 0, иначе
    // `sumByCurrency` сложил бы NaN и страница показала бы «—».
    const zero = await caller.invoices.create({
      dueDate: dayIso(3),
      items: [{ name: "Скидка по договору", qty: 1, price: 0 }],
    })
    await caller.invoices.updateStatus({ id: zero.id, status: "SENT" })
    expect(Number(zero.total)).toBe(0)
    const summary = await caller.invoices.summary({ overdueBefore: isoDateOnly(now) })
    const rub = summary.issued.find((row) => row.currency === "RUB")
    expect(rub?.total).toBe(60000)
  })

  it("без overdueBefore сводка берёт сегодняшний день и не падает", async () => {
    const summary = await caller.invoices.summary()
    expect(typeof summary.overdue).toBe("number")
    expect(summary.overdue).toBeGreaterThanOrEqual(0)
  })

  it("битый день отклоняется, а не съезжает на месяц вперёд", async () => {
    await expect(caller.invoices.summary({ overdueBefore: "2026-02-30" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    })
    await expect(caller.invoices.summary({ overdueBefore: "15.12.2026" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    })
  })

  it("зритель видит ту же сводку, админ — тоже; гость — нет", async () => {
    const viewer = await makeCaller("VIEWER").invoices.summary({ overdueBefore: isoDateOnly(now) })
    const admin = await caller.invoices.summary({ overdueBefore: isoDateOnly(now) })
    expect(viewer).toEqual(admin)
    await expect(makeCaller("ANON").invoices.summary()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    })
  })
})
