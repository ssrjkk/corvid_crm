import { z } from "zod"
import { TRPCError } from "@trpc/server"
import { router, authedProcedure, adminProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import {
  emailSchema,
  phoneSchema,
  requiredText,
  shortTextSchema,
  customFieldValuesSchema,
} from "../validation"
import { resolveFieldValues } from "../custom-fields"
import { authorSelect, buildExport, listPage, withCustomFieldColumns } from "../list-query"
import { createdAtWindow, searchOr } from "../filters"
import { exportRequestSchema, instantRangeSchema, listPageSchema, searchSchema } from "../validation"
import { DETAIL_ACTIVITY_LIMIT, EXPORT_ROW_MAX } from "@/lib/list-limits"
import { dayKeyInZone } from "@/lib/labels"
import { CustomEntityType } from "@/generated/prisma/client"
import type { Prisma } from "@/generated/prisma/client"
import { auditDate, recordAudit } from "../audit"

const contactsFilterSchema = instantRangeSchema.extend({ companyId: z.string().optional(), search: searchSchema })

const contactsListSchema = listPageSchema.merge(contactsFilterSchema)

/** Выгрузка делит предикат со списком (W4). */
const contactsExportSchema = contactsFilterSchema.merge(exportRequestSchema)

function contactsWhere(
  input: z.infer<typeof contactsFilterSchema> | undefined,
): Prisma.ContactWhereInput {
  const createdAt = createdAtWindow(input ?? {})
  const terms = input?.search?.trim().split(/\s+/).filter(Boolean) ?? []
  return {
    ...(terms.length ? { AND: terms.map((term) => ({ OR: searchOr(term, ["firstName", "lastName", "email"]) })) } : {}),
    // «Все компании» приходит как отсутствие поля, а не как пустая строка.
    ...(input?.companyId ? { companyId: input.companyId } : {}),
    ...(createdAt ? { createdAt } : {}),
  }
}

export const contactsRouter = router({
  getAll: authedProcedure.input(contactsListSchema.optional()).query(async ({ input }) => {
    const where = contactsWhere(input)
    return listPage(
      input,
      (page) =>
        prisma.contact.findMany({
          where,
          include: {
            company: true,
            _count: { select: { deals: true, activities: true } },
          },
          orderBy: { createdAt: "desc" },
          take: page.take,
          skip: page.skip,
        }),
      () => prisma.contact.count({ where }),
    )
  }),

  /** CSV контактов (W4): все подходящие строки, а не экран, + кастомные поля. */
  exportCsv: authedProcedure.input(contactsExportSchema.optional()).query(async ({ input }) => {
    const where = contactsWhere(input)
    const zone = input?.timeZone ?? "UTC"
    const [contacts, total] = await Promise.all([
      prisma.contact.findMany({
        where,
        include: { company: true },
        orderBy: { createdAt: "desc" },
        take: EXPORT_ROW_MAX,
      }),
      prisma.contact.count({ where }),
    ])
    const { header, rows } = await withCustomFieldColumns({
      entityType: CustomEntityType.CONTACT,
      records: contacts,
      header: ["Имя", "Фамилия", "Email", "Телефон", "Должность", "Компания", "Добавлен"],
      rows: contacts.map((contact) => [
        contact.firstName,
        contact.lastName ?? "",
        contact.email ?? "",
        contact.phone ?? "",
        contact.position ?? "",
        contact.company?.name ?? "",
        dayKeyInZone(contact.createdAt, zone),
      ]),
    })
    return buildExport({ filename: "contacts.csv", header, rows, total })
  }),

  getById: authedProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ input }) => {
      const contact = await prisma.contact.findUnique({
        where: { id: input.id },
        include: {
          company: true,
          deals: {
            include: { stage: true, company: true },
            orderBy: { createdAt: "desc" },
          },
          activities: {
            // Лента не архив: последние DETAIL_ACTIVITY_LIMIT, полное число — в _count.
            include: { user: { select: authorSelect }, deal: true },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: DETAIL_ACTIVITY_LIMIT,
          },
          // V33: кастомные поля контакта — в порядке, заданном админом.
          customFields: {
            orderBy: { field: { order: "asc" } },
            include: { field: true },
          },
          _count: { select: { activities: true } },
        },
      })
      if (!contact) return null
      const { _count, ...rest } = contact
      return { ...rest, activityTotal: _count.activities }
    }),

  create: authedProcedure
    .input(
      z.object({
        firstName: requiredText("имя контакта"),
        lastName: shortTextSchema,
        email: emailSchema,
        phone: phoneSchema,
        companyId: z.string().optional(),
        position: shortTextSchema,
        fields: customFieldValuesSchema.optional(),
      })
    )
    .mutation(async ({ input }) => {
      const { fields, ...data } = input
      return prisma.$transaction(async (tx) => {
        const rows = fields ? await resolveFieldValues(CustomEntityType.CONTACT, fields, tx) : []
        const contact = await tx.contact.create({ data })
        if (rows.length > 0) {
          await tx.contactFieldValue.createMany({
            data: rows.map((row) => ({ ...row, contactId: contact.id })),
          })
        }
        return contact
      })
    }),

  update: authedProcedure
    .input(
      z.object({
        id: z.string(),
        expectedUpdatedAt: z.date(),
        firstName: requiredText("имя контакта").optional(),
        lastName: shortTextSchema,
        email: emailSchema,
        phone: phoneSchema,
        companyId: z.string().optional().nullable(),
        position: shortTextSchema,
        // Семантика «полной замены» — как у сделок и компаний (V32/V33).
        fields: customFieldValuesSchema.optional(),
      })
    )
    .mutation(async ({ input }) => {
      const { id, expectedUpdatedAt, fields, ...data } = input
      return prisma.$transaction(async (tx) => {
        const current = await tx.contact.findUnique({ where: { id } })
        if (!current) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Контакт не найден — обновите страницу" })
        }
        const changed = "Контакт уже изменён. Откройте его заново и повторите правку."
        if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
          throw new TRPCError({ code: "CONFLICT", message: changed })
        }
        const rows = fields ? await resolveFieldValues(CustomEntityType.CONTACT, fields, tx) : null
        const updated = await tx.contact.updateMany({
          where: { id, updatedAt: expectedUpdatedAt },
          data: { ...data, updatedAt: new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1)) },
        })
        if (updated.count !== 1) {
          throw new TRPCError({ code: "CONFLICT", message: changed })
        }
        if (rows) {
          await tx.contactFieldValue.deleteMany({ where: { contactId: id } })
          if (rows.length > 0) {
            await tx.contactFieldValue.createMany({
              data: rows.map((row) => ({ ...row, contactId: id })),
            })
          }
        }
        return tx.contact.findUniqueOrThrow({ where: { id } })
      })
    }),

  delete: adminProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ ctx, input }) =>
      prisma.$transaction(async (tx) => {
        const before = await tx.contact.findUnique({
          where: { id: input.id },
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            phone: true,
            position: true,
            companyId: true,
            createdAt: true,
          },
        })
        const deleted = await tx.contact.delete({ where: { id: input.id } })
        if (before) {
          await recordAudit(tx, ctx, {
            action: "contact.delete",
            entityType: "Contact",
            entityId: before.id,
            before: {
              firstName: before.firstName,
              lastName: before.lastName,
              email: before.email,
              phone: before.phone,
              position: before.position,
              companyId: before.companyId,
              createdAt: auditDate(before.createdAt),
            },
          })
        }
        return deleted
      })
    ),
})
