import { z } from "zod"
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
import { buildExport, listPage, withCustomFieldColumns } from "../list-query"
import { createdAtWindow } from "../filters"
import { exportRequestSchema, instantRangeSchema, listPageSchema } from "../validation"
import { EXPORT_ROW_MAX } from "@/lib/list-limits"
import { dayKeyInZone } from "@/lib/labels"
import { CustomEntityType } from "@/generated/prisma/client"
import type { Prisma } from "@/generated/prisma/client"

const contactsFilterSchema = instantRangeSchema.extend({ companyId: z.string().optional() })

const contactsListSchema = listPageSchema.merge(contactsFilterSchema)

/** Выгрузка делит предикат со списком (W4). */
const contactsExportSchema = contactsFilterSchema.merge(exportRequestSchema)

function contactsWhere(
  input: z.infer<typeof contactsFilterSchema> | undefined,
): Prisma.ContactWhereInput {
  const createdAt = createdAtWindow(input ?? {})
  return {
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
      return prisma.contact.findUnique({
        where: { id: input.id },
        include: {
          company: true,
          deals: {
            include: { stage: true, company: true },
            orderBy: { createdAt: "desc" },
          },
          activities: {
            include: { user: true, deal: true },
            orderBy: { createdAt: "desc" },
          },
          // V33: кастомные поля контакта — в порядке, заданном админом.
          customFields: {
            orderBy: { field: { order: "asc" } },
            include: { field: true },
          },
        },
      })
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
      const rows = fields
        ? await resolveFieldValues(CustomEntityType.CONTACT, fields)
        : []
      return prisma.$transaction(async (tx) => {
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
      const { id, fields, ...data } = input
      const rows = fields
        ? await resolveFieldValues(CustomEntityType.CONTACT, fields)
        : null
      return prisma.$transaction(async (tx) => {
        const contact = await tx.contact.update({ where: { id }, data })
        if (rows) {
          await tx.contactFieldValue.deleteMany({ where: { contactId: id } })
          if (rows.length > 0) {
            await tx.contactFieldValue.createMany({
              data: rows.map((row) => ({ ...row, contactId: id })),
            })
          }
        }
        return contact
      })
    }),

  delete: adminProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input }) => {
      return prisma.contact.delete({ where: { id: input.id } })
    }),
})
