import { z } from "zod"
import { TRPCError } from "@trpc/server"
import { router, authedProcedure, adminProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import { formatInvoiceNumber } from "../invoice-number"
import { defaultCurrencySchema } from "../currency"
import {
  invoiceItemsSchema,
  isoDaySchema,
  listPageSchema,
  searchSchema,
  optionalDateStringSchema,
  optionalText,
  LIMITS,
} from "../validation"
import { listPage } from "../list-query"
import { searchOr } from "../filters"
import type { Prisma } from "@/generated/prisma/client"
import { sumByCurrency, type CurrencyTotal } from "@/lib/currency"
import { invoiceTotal } from "@/lib/money"
import { isoDateOnly } from "@/lib/labels"
import { InvoiceStatus } from "@/generated/prisma/client"
import { auditDate, auditDecimal, recordAudit } from "../audit"

const invoiceListSchema = listPageSchema.extend({ search: searchSchema })

export const invoicesRouter = router({
  getAll: authedProcedure.input(invoiceListSchema.optional()).query(async ({ input }) => {
    const matches = searchOr(input?.search, ["number"])
    const where: Prisma.InvoiceWhereInput = matches ? {
      OR: [...matches, { company: { OR: searchOr(input?.search, ["name"]) } }],
    } : {}
    return listPage(
      input,
      (page) =>
        prisma.invoice.findMany({
          where,
          // `items` в список не едут (W4): строке нужен итог, а он лежит в
          // `total`. Позиции остаются в getById — там, где их печатают.
          include: {
            // Строка списка читает имена клиента и название сделки; полные
            // ряды (адрес, реквизиты, описание) нужны только карточке getById.
            company: { select: { id: true, name: true } },
            contact: { select: { id: true, firstName: true, lastName: true } },
            deal: { select: { id: true, title: true } },
          },
          orderBy: { createdAt: "desc" },
          take: page.take,
          skip: page.skip,
        }),
      () => prisma.invoice.count({ where }),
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
      return prisma.$transaction(async (tx) => {
        // Запись первой берёт SQLite write-lock до чтения счётчика. Максимум
        // учитывает прямые demo/legacy-вставки, но никогда не уменьшает счётчик.
        // Строго INV-[0-9]+: CAST без фильтра принял бы INV-12oops за 12.
        await tx.$executeRaw`
          INSERT INTO "InvoiceSequence" ("id", "lastValue")
          SELECT 1, COALESCE(MAX(CAST(SUBSTR("number", 5) AS BIGINT)), 0)
          FROM "Invoice"
          WHERE SUBSTR("number", 1, 4) = 'INV-'
            AND LENGTH(SUBSTR("number", 5)) > 0
            AND SUBSTR("number", 5) NOT GLOB '*[^0-9]*'
            AND INSTR("number", CHAR(0)) = 0
          ON CONFLICT ("id") DO UPDATE
          SET "lastValue" = MAX("InvoiceSequence"."lastValue", excluded."lastValue")
        `
        const current = await tx.invoiceSequence.findUniqueOrThrow({ where: { id: 1 } })
        // SQLite CAST saturates at signed int64; fail closed rather than reuse
        // a lower number if a legacy document exhausted the numeric range.
        if (current.lastValue >= BigInt("9223372036854775807")) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Диапазон номеров счетов исчерпан" })
        }
        const sequence = await tx.invoiceSequence.update({
          where: { id: 1 },
          data: { lastValue: { increment: 1 } },
        })
        return tx.invoice.create({
          data: {
            number: formatInvoiceNumber(sequence.lastValue),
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
      }, { maxWait: 10_000 })
    }),

  updateStatus: authedProcedure
    .input(
      z.object({
        id: z.string(),
        status: z.enum(["DRAFT", "SENT", "PAID", "CANCELLED"]),
      })
    )
    .mutation(async ({ input }) => {
      return prisma.$transaction(async (tx) => {
        const { company, contact, ...invoice } = await tx.invoice.findUniqueOrThrow({
          where: { id: input.id },
          include: { company: true, contact: true },
        })
        // Повтор запроса не меняет даже updatedAt, paidAt или issuedAt.
        if (invoice.status === input.status) return invoice
        const allowed = invoice.status === "DRAFT"
          ? ["SENT", "PAID", "CANCELLED"]
          : invoice.status === "SENT" ? ["PAID", "CANCELLED"] : []
        if (!allowed.includes(input.status)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Недопустимый переход статуса счёта",
          })
        }
        const now = new Date()
        const issuing = invoice.status === "DRAFT" && (input.status === "SENT" || input.status === "PAID")
        return tx.invoice.update({
          where: { id: input.id, status: invoice.status },
          data: {
            status: input.status,
            ...(input.status === "PAID" ? { paidAt: now } : {}),
            ...(issuing ? {
              issuedAt: now,
              clientNameSnapshot: company?.name
                ?? (contact ? `${contact.firstName} ${contact.lastName ?? ""}`.trim() : null),
              clientEmailSnapshot: company?.email ?? contact?.email ?? null,
              clientAddressSnapshot: company?.address ?? null,
            } : {}),
          },
        })
      })
    }),

  delete: adminProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ ctx, input }) =>
      prisma.$transaction(async (tx) => {
        const invoice = await tx.invoice.findUniqueOrThrow({ where: { id: input.id } })
        if (invoice.status !== "DRAFT") {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Удалить можно только черновик счёта" })
        }
        const deleted = await tx.invoice.delete({ where: { id: input.id, status: "DRAFT" } })
        await recordAudit(tx, ctx, {
          action: "invoice.delete",
          entityType: "Invoice",
          entityId: invoice.id,
          before: {
            number: invoice.number,
            status: invoice.status,
            total: auditDecimal(invoice.total),
            currency: invoice.currency,
            companyId: invoice.companyId,
            contactId: invoice.contactId,
            dealId: invoice.dealId,
            issueDate: auditDate(invoice.issueDate),
            createdAt: auditDate(invoice.createdAt),
          },
        })
        return deleted
      })
    ),
})
