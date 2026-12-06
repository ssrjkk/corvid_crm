import { z } from "zod"
import { router, authedProcedure, adminProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import {
  createInvoiceWithNumber,
  formatInvoiceNumber,
  parseInvoiceSequence,
} from "../invoice-number"
import { defaultCurrencySchema } from "../currency"
import {
  invoiceItemsSchema,
  isoDaySchema,
  listPageSchema,
  optionalDateStringSchema,
  optionalText,
  LIMITS,
} from "../validation"
import { listPage } from "../list-query"
import { sumByCurrency, type CurrencyTotal } from "@/lib/currency"
import { invoiceTotal } from "@/lib/money"
import { isoDateOnly } from "@/lib/labels"
import { InvoiceStatus } from "@/generated/prisma/client"

export const invoicesRouter = router({
  getAll: authedProcedure.input(listPageSchema.optional()).query(async ({ input }) => {
    return listPage(
      input,
      (page) =>
        prisma.invoice.findMany({
          // `items` в список не едут (W4): строке нужен итог, а он лежит в
          // `total`. Позиции остаются в getById — там, где их печатают.
          include: {
            company: true,
            contact: true,
            deal: true,
          },
          orderBy: { createdAt: "desc" },
          take: page.take,
          skip: page.skip,
        }),
      () => prisma.invoice.count(),
    )
  }),

  /**
   * Сводка страницы (W4): деньги складываются по всей таблице, потому что
   * список на экране — уже одна страница. Складывать строки страницы означало
   * бы показывать «Выставлено: 124 000 ₽» над 10 000 счетов.
   *
   * `overdueBefore` — календарный день зрителя (YYYY-MM-DD). Счёт считает по
   * каноническому дню `dueDate`, и правило совпадает с подсветкой строки:
   * `isPastDateOnly(due, now)` истинно ровно тогда, когда день счёта раньше
   * локального дня `now` (гейт tests/server/invoice-overdue-parity.test.ts).
   */
  summary: authedProcedure
    .input(z.object({ overdueBefore: isoDaySchema.optional() }).optional())
    .query(async ({ input }) => {
      const cutoff = new Date(
        `${input?.overdueBefore ?? isoDateOnly(new Date())}T00:00:00.000Z`,
      )
      const [grouped, overdue] = await Promise.all([
        prisma.invoice.groupBy({
          by: ["status", "currency"],
          where: { status: { in: [InvoiceStatus.SENT, InvoiceStatus.PAID] } },
          _sum: { total: true },
        }),
        prisma.invoice.count({
          where: { status: InvoiceStatus.SENT, dueDate: { lt: cutoff } },
        }),
      ])
      const totalsFor = (status: InvoiceStatus): CurrencyTotal[] =>
        sumByCurrency(
          grouped
            .filter((row) => row.status === status)
            .map((row) => ({ amount: Number(row._sum.total ?? 0), currency: row.currency })),
        )
      return {
        issued: totalsFor(InvoiceStatus.SENT),
        received: totalsFor(InvoiceStatus.PAID),
        overdue,
      }
    }),

  getById: authedProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ input }) => {
      return prisma.invoice.findUnique({
        where: { id: input.id },
        include: {
          items: { orderBy: { position: "asc" } },
          company: true,
          contact: true,
          deal: true,
        },
      })
    }),

  create: authedProcedure
    .input(
      z.object({
        companyId: z.string().optional(),
        contactId: z.string().optional(),
        dealId: z.string().optional(),
        dueDate: optionalDateStringSchema,
        currency: defaultCurrencySchema,
        note: optionalText(LIMITS.note),
        items: invoiceItemsSchema,
      })
    )
    .mutation(async ({ input }) => {
      // Номер: максимальный суффикс + 1 (не count — после удаления счёта
      // count выдавал уже занятый номер). Чтение максимума и вставка закрыты в
      // одну транзакцию: без неё N параллельных create читают один и тот же
      // максимум, а бюджета ретрая (3 попытки) не хватает, чтобы очередь
      // рассосалась. Замер 06.12.2026 до правки: 8 параллельных create, у
      // последнего TRPCError CONFLICT «Такая запись уже существует» вместо
      // счёта. Ретрай оставлен как страховка — пересчёт дешевле нового окна.
      return prisma.$transaction(async (tx) =>
        createInvoiceWithNumber(
          3,
          async () => {
            const existing = await tx.invoice.findMany({ select: { number: true } })
            const max = existing.reduce(
              (highest, invoice) => Math.max(highest, parseInvoiceSequence(invoice.number)),
              0
            )
            return formatInvoiceNumber(max + 1)
          },
          (number) =>
            tx.invoice.create({
              data: {
                number,
                currency: input.currency,
                // Итог пишется один раз вместе с позициями (W4): список, печать и
                // сводка показывают одно число, а не пересобирают его из строк.
                total: invoiceTotal(input.items),
                note: input.note,
                dueDate: input.dueDate ? new Date(input.dueDate) : undefined,
                companyId: input.companyId,
                contactId: input.contactId,
                dealId: input.dealId,
                items: {
                  create: input.items.map((item, index) => ({
                    name: item.name,
                    qty: item.qty,
                    price: item.price,
                    position: index,
                  })),
                },
              },
              include: { items: true, company: true, contact: true, deal: true },
            })
        )
      )
    }),

  updateStatus: authedProcedure
    .input(
      z.object({
        id: z.string(),
        status: z.enum(["DRAFT", "SENT", "PAID", "CANCELLED"]),
      })
    )
    .mutation(async ({ input }) => {
      return prisma.invoice.update({
        where: { id: input.id },
        data: {
          status: input.status,
          paidAt: input.status === "PAID" ? new Date() : null,
        },
      })
    }),

  delete: adminProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input }) => {
      return prisma.invoice.delete({ where: { id: input.id } })
    }),
})
