import { z } from "zod"
import { TRPCError } from "@trpc/server"
import { router, authedProcedure, adminProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import {
  addressSchema,
  emailSchema,
  phoneSchema,
  requiredText,
  optionalText,
  websiteSchema,
  customFieldValuesSchema,
} from "../validation"
import { resolveFieldValues } from "../custom-fields"
import { authorSelect, buildExport, listPage, withCustomFieldColumns } from "../list-query"
import { createdAtWindow, searchOr } from "../filters"
import {
  exportRequestSchema,
  instantRangeSchema,
  listPageSchema,
  searchSchema,
} from "../validation"
import { DETAIL_ACTIVITY_LIMIT, EXPORT_ROW_MAX } from "@/lib/list-limits"
import { dayKeyInZone } from "@/lib/labels"
import { CustomEntityType } from "@/generated/prisma/client"
import type { Prisma } from "@/generated/prisma/client"
import { auditDate, recordAudit } from "../audit"

const companiesFilterSchema = instantRangeSchema.extend({ search: searchSchema })

const companiesListSchema = listPageSchema.merge(companiesFilterSchema)

/** Выгрузка делит предикат со списком (W4). */
const companiesExportSchema = companiesFilterSchema.merge(exportRequestSchema)

function companiesWhere(
  input: z.infer<typeof companiesFilterSchema> | undefined,
): Prisma.CompanyWhereInput {
  const createdAt = createdAtWindow(input ?? {})
  // Тот же предикат, что резал массив на странице: подстрока по name ИЛИ
  // email + окно по локальным суткам создания.
  const OR = searchOr(input?.search, ["name", "email"])
  return {
    ...(OR ? { OR } : {}),
    ...(createdAt ? { createdAt } : {}),
  }
}

export const companiesRouter = router({
  getAll: authedProcedure
    .input(companiesListSchema.optional())
    .query(async ({ input }) => {
      const where = companiesWhere(input)
      return listPage(
        input,
        (page) =>
          prisma.company.findMany({
            where,
            include: {
              _count: { select: { contacts: true, deals: true } },
            },
            orderBy: { createdAt: "desc" },
            take: page.take,
            skip: page.skip,
          }),
        () => prisma.company.count({ where }),
      )
    }),

  /** CSV компаний (W4): все подходящие строки, а не экран, + кастомные поля. */
  exportCsv: authedProcedure
    .input(companiesExportSchema.optional())
    .query(async ({ input }) => {
      const where = companiesWhere(input)
      const zone = input?.timeZone ?? "UTC"
      const [companies, total] = await Promise.all([
        prisma.company.findMany({
          where,
          include: { _count: { select: { contacts: true, deals: true } } },
          orderBy: { createdAt: "desc" },
          take: EXPORT_ROW_MAX,
        }),
        prisma.company.count({ where }),
      ])
      const { header, rows } = await withCustomFieldColumns({
        entityType: CustomEntityType.COMPANY,
        records: companies,
        header: ["Название", "Email", "Телефон", "Сайт", "Адрес", "Контактов", "Сделок", "Добавлена"],
        rows: companies.map((company) => [
          company.name,
          company.email ?? "",
          company.phone ?? "",
          company.website ?? "",
          company.address ?? "",
          company._count.contacts,
          company._count.deals,
          dayKeyInZone(company.createdAt, zone),
        ]),
      })
      return buildExport({ filename: "companies.csv", header, rows, total })
    }),

  getById: authedProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ input }) => {
      const company = await prisma.company.findUnique({
        where: { id: input.id },
        include: {
          contacts: { orderBy: { createdAt: "desc" } },
          deals: {
            include: { stage: true, contact: true },
            orderBy: { createdAt: "desc" },
          },
          // V33: кастомные поля компании — в порядке, заданном админом.
          customFields: {
            orderBy: { field: { order: "asc" } },
            include: { field: true },
          },
        },
      })
      if (!company) return null

      // Activity has no direct company relation, so collect all activity
      // that belongs to the company's contacts or deals. Лента ограничена
      // последними DETAIL_ACTIVITY_LIMIT; полное число — отдельным count.
      const activityWhere = {
        OR: [
          { contact: { companyId: input.id } },
          { deal: { companyId: input.id } },
        ],
      }
      const [activities, activityTotal] = await Promise.all([
        prisma.activity.findMany({
          where: activityWhere,
          include: { deal: true, contact: true, user: { select: authorSelect } },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: DETAIL_ACTIVITY_LIMIT,
        }),
        prisma.activity.count({ where: activityWhere }),
      ])

      return { ...company, activities, activityTotal }
    }),

  create: authedProcedure
    .input(
      z.object({
        name: requiredText("название компании"),
        email: emailSchema,
        phone: phoneSchema,
        website: websiteSchema,
        address: addressSchema,
        description: optionalText(),
        fields: customFieldValuesSchema.optional(),
      })
    )
    .mutation(async ({ input }) => {
      const { fields, ...data } = input
      return prisma.$transaction(async (tx) => {
        const rows = fields ? await resolveFieldValues(CustomEntityType.COMPANY, fields, tx) : []
        const company = await tx.company.create({ data })
        if (rows.length > 0) {
          await tx.companyFieldValue.createMany({
            data: rows.map((row) => ({ ...row, companyId: company.id })),
          })
        }
        return company
      })
    }),

  update: authedProcedure
    .input(
      z.object({
        id: z.string(),
        expectedUpdatedAt: z.date(),
        name: requiredText("название компании").optional(),
        email: emailSchema,
        phone: phoneSchema,
        website: websiteSchema,
        address: addressSchema,
        description: optionalText(),
        // Семантика «полной замены» — как у сделок (V32).
        fields: customFieldValuesSchema.optional(),
      })
    )
    .mutation(async ({ input }) => {
      const { id, expectedUpdatedAt, fields, ...data } = input
      return prisma.$transaction(async (tx) => {
        const current = await tx.company.findUnique({ where: { id } })
        if (!current) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Компания не найдена — обновите страницу" })
        }
        const changed = "Компания уже изменена. Откройте её заново и повторите правку."
        if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
          throw new TRPCError({ code: "CONFLICT", message: changed })
        }
        const rows = fields ? await resolveFieldValues(CustomEntityType.COMPANY, fields, tx) : null
        const updated = await tx.company.updateMany({
          where: { id, updatedAt: expectedUpdatedAt },
          data: { ...data, updatedAt: new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1)) },
        })
        if (updated.count !== 1) {
          throw new TRPCError({ code: "CONFLICT", message: changed })
        }
        if (rows) {
          await tx.companyFieldValue.deleteMany({ where: { companyId: id } })
          if (rows.length > 0) {
            await tx.companyFieldValue.createMany({
              data: rows.map((row) => ({ ...row, companyId: id })),
            })
          }
        }
        return tx.company.findUniqueOrThrow({ where: { id } })
      })
    }),

  delete: adminProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ ctx, input }) =>
      prisma.$transaction(async (tx) => {
        const before = await tx.company.findUnique({
          where: { id: input.id },
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            website: true,
            createdAt: true,
          },
        })
        // Связи (контакты/сделки/счета) отвязываются FK-политикой, поэтому
        // снимок хранит саму компанию, а не её каскад: аудит — след действия,
        // а не вторая копия базы.
        const deleted = await tx.company.delete({ where: { id: input.id } })
        if (before) {
          await recordAudit(tx, ctx, {
            action: "company.delete",
            entityType: "Company",
            entityId: before.id,
            before: {
              name: before.name,
              email: before.email,
              phone: before.phone,
              website: before.website,
              createdAt: auditDate(before.createdAt),
            },
          })
        }
        return deleted
      })
    ),
})
