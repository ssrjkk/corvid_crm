import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { router, authedProcedure, adminProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import { currencySchema, defaultCurrencySchema } from "../currency"
import {
  amountRangeSchema,
  customFieldValuesSchema,
  exportRequestSchema,
  instantRangeSchema,
  listPageSchema,
  moneySchema,
  searchSchema,
  optionalText,
  optionalNullableTagsSchema,
  tagsSchema,
  titleSchema,
} from "../validation"
import { resolveFieldValues } from "../custom-fields"
import { assigneeSelect, authorSelect, buildExport, listPage, ownerSelect, withCustomFieldColumns } from "../list-query"
import { createdAtWindow, searchOr, valueWindow } from "../filters"
import { DETAIL_ACTIVITY_LIMIT, EXPORT_ROW_MAX } from "@/lib/list-limits"
import { dealStatusLabels, dayKeyInZone } from "@/lib/labels"
import { roundMoney } from "@/lib/money"
import { stateForStage } from "../deal-state"
import { CustomEntityType, DealStatus } from "@/generated/prisma/client"
import type { Prisma } from "@/generated/prisma/client"
import { auditDate, auditDecimal, recordAudit } from "../audit"

/**
 * Фильтры списка сделок (W4): раньше `useMemo` на странице резал весь массив
 * после того, как он приехал целиком. Состав предикатов перенесён дословно —
 * статус, окно по локальным суткам создания, окно по сумме.
 */
const dealsFilterSchema = instantRangeSchema
  .merge(amountRangeSchema)
  .extend({ status: z.nativeEnum(DealStatus).optional(), search: searchSchema })

const dealsListSchema = listPageSchema.merge(dealsFilterSchema)

/** Выгрузка делит предикат со списком: «экспорт = то, что на экране» (W4). */
const dealsExportSchema = dealsFilterSchema.merge(exportRequestSchema)

function dealsWhere(input: z.infer<typeof dealsFilterSchema> | undefined): Prisma.DealWhereInput {
  const createdAt = createdAtWindow(input ?? {})
  const value = valueWindow(input ?? {})
  const matches = searchOr(input?.search, ["title"])
  return {
    ...(matches ? { OR: [...matches, { company: { OR: searchOr(input?.search, ["name"]) } }] } : {}),
    ...(input?.status ? { status: input.status } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(value ? { value } : {}),
  }
}

async function findStage(tx: Prisma.TransactionClient, stageId: string | null) {
  if (stageId === null) return null
  const stage = await tx.pipelineStage.findUnique({ where: { id: stageId } })
  if (!stage) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Этап не найден — обновите страницу" })
  }
  return stage
}

const DEAL_CHANGED = "Сделка уже изменена. Откройте её заново и повторите правку."

async function findDeal(tx: Prisma.TransactionClient, id: string) {
  const deal = await tx.deal.findUnique({ where: { id }, include: { stage: true } })
  if (!deal) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Сделка не найдена — обновите страницу" })
  }
  return deal
}

export const dealsRouter = router({
  getAll: authedProcedure.input(dealsListSchema.optional()).query(async ({ input }) => {
    const where = dealsWhere(input)
    return listPage(
      input,
      (page) =>
        prisma.deal.findMany({
          where,
          include: {
            stage: true,
            // Список читает только имя компании и имя контакта: полные ряды
            // (адрес, сайт, заметки, email/телефон контакта) ехали в каждый
            // из 50 элементов страницы зря. Карточка по-прежнему берёт всё.
            company: { select: { id: true, name: true } },
            contact: { select: { id: true, firstName: true, lastName: true } },
            owner: { select: ownerSelect },
            _count: {
              select: { tasks: true, activities: true },
            },
          },
          orderBy: { createdAt: "desc" },
          take: page.take,
          skip: page.skip,
        }),
      () => prisma.deal.count({ where }),
    )
  }),

  /**
   * CSV сделок (W4): строки считает сервер, потому что список на экране — уже
   * только страница. Колонки кастомных полей добавляются двумя запросами на всю
   * выборку (см. `customFieldColumns`), а не по запросу на сделку.
   */
  exportCsv: authedProcedure.input(dealsExportSchema.optional()).query(async ({ input }) => {
    const where = dealsWhere(input)
    const zone = input?.timeZone ?? "UTC"
    const [deals, total] = await Promise.all([
      prisma.deal.findMany({
        where,
        include: { stage: true, company: true, contact: true },
        orderBy: { createdAt: "desc" },
        take: EXPORT_ROW_MAX,
      }),
      prisma.deal.count({ where }),
    ])
    const { header, rows } = await withCustomFieldColumns({
      entityType: CustomEntityType.DEAL,
      records: deals,
      header: ["Название", "Сумма", "Валюта", "Статус", "Этап", "Компания", "Контакт", "Создана"],
      rows: deals.map((deal) => [
        deal.title,
        roundMoney(Number(deal.value || 0)),
        deal.currency,
        dealStatusLabels[deal.status] ?? deal.status,
        deal.stage?.name ?? "",
        deal.company?.name ?? "",
        deal.contact ? `${deal.contact.firstName} ${deal.contact.lastName ?? ""}`.trim() : "",
        dayKeyInZone(deal.createdAt, zone),
      ]),
    })
    return buildExport({ filename: "deals.csv", header, rows, total })
  }),

  getById: authedProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ input }) => {
      const deal = await prisma.deal.findUnique({
        where: { id: input.id },
        include: {
          stage: true,
          company: true,
          contact: true,
          owner: { select: ownerSelect },
          // Значения кастомных полей — в порядке, заданном админом.
          customFields: {
            orderBy: { field: { order: "asc" } },
            include: { field: true },
          },
          tasks: {
            include: { assignee: { select: assigneeSelect } },
            orderBy: { createdAt: "desc" },
          },
          activities: {
            // Лента не архив: последние DETAIL_ACTIVITY_LIMIT, полное число — в _count.
            include: { user: { select: authorSelect }, contact: true },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: DETAIL_ACTIVITY_LIMIT,
          },
          project: true,
          _count: { select: { activities: true } },
        },
      })
      if (!deal) return null
      const { _count, ...rest } = deal
      return { ...rest, activityTotal: _count.activities }
    }),

  create: authedProcedure
    .input(
      z.object({
        title: titleSchema,
        description: optionalText(),
        value: moneySchema.optional(),
        currency: defaultCurrencySchema,
        companyId: z.string().optional(),
        contactId: z.string().optional(),
        stageId: z.string().nullable().optional(),
        tags: tagsSchema,
        fields: customFieldValuesSchema.optional(),
      })
    )
    .mutation(async ({ input }) => {
      const { fields, ...data } = input
      return prisma.$transaction(async (tx) => {
        const stage = data.stageId === undefined
          ? await tx.pipelineStage.findFirst({ orderBy: { order: "asc" } })
          : await findStage(tx, data.stageId)
        const rows = fields ? await resolveFieldValues(CustomEntityType.DEAL, fields, tx) : []
        const deal = await tx.deal.create({
          data: {
            ...data,
            stageId: stage?.id ?? null,
            ...stateForStage(stage?.kind ?? null),
          },
          include: {
            stage: true,
            company: true,
            contact: true,
          },
        })
        if (rows.length > 0) {
          await tx.dealFieldValue.createMany({
            data: rows.map((row) => ({ ...row, dealId: deal.id })),
          })
        }
        return deal
      })
    }),

  update: authedProcedure
    .input(
      z.object({
        id: z.string(),
        expectedUpdatedAt: z.date(),
        title: titleSchema.optional(),
        description: optionalText(),
        value: moneySchema.optional(),
        currency: currencySchema.optional(),
        companyId: z.string().optional().nullable(),
        contactId: z.string().optional().nullable(),
        stageId: z.string().optional().nullable(),
        tags: optionalNullableTagsSchema,
        // Семантика «полной замены»: форма присылает ВСЕ заполненные поля,
        // отсутствующие в массиве значения снимаются. fields: [] — очистить.
        fields: customFieldValuesSchema.optional(),
      })
    )
    .mutation(async ({ input }) => {
      const { id, expectedUpdatedAt, fields, ...data } = input
      return prisma.$transaction(async (tx) => {
        const previous = await findDeal(tx, id)
        if (previous.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
          throw new TRPCError({ code: "CONFLICT", message: DEAL_CHANGED })
        }
        const state = data.stageId === undefined
          ? {}
          : stateForStage((await findStage(tx, data.stageId))?.kind ?? null, previous)
        const rows = fields ? await resolveFieldValues(CustomEntityType.DEAL, fields, tx) : null
        const updated = await tx.deal.updateMany({
          where: { id, updatedAt: expectedUpdatedAt },
          data: {
            ...data,
            ...state,
            updatedAt: new Date(Math.max(Date.now(), previous.updatedAt.getTime() + 1)),
          },
        })
        if (updated.count !== 1) {
          throw new TRPCError({ code: "CONFLICT", message: DEAL_CHANGED })
        }
        if (rows) {
          await tx.dealFieldValue.deleteMany({ where: { dealId: id } })
          if (rows.length > 0) {
            await tx.dealFieldValue.createMany({
              data: rows.map((row) => ({ ...row, dealId: id })),
            })
          }
        }
        return tx.deal.findUniqueOrThrow({ where: { id } })
      })
    }),

  updateStage: authedProcedure
    .input(z.object({ id: z.string(), stageId: z.string().nullable() }))
    .mutation(async ({ input }) => {
      return prisma.$transaction(async (tx) => {
        const deal = await findDeal(tx, input.id)
        const stage = await findStage(tx, input.stageId)
        const updated = await tx.deal.updateMany({
          where: { id: input.id, updatedAt: deal.updatedAt },
          data: {
            stageId: input.stageId,
            ...stateForStage(stage?.kind ?? null, deal),
            updatedAt: new Date(Math.max(Date.now(), deal.updatedAt.getTime() + 1)),
          },
        })
        if (updated.count !== 1) {
          throw new TRPCError({ code: "CONFLICT", message: DEAL_CHANGED })
        }
        return tx.deal.findUniqueOrThrow({ where: { id: input.id } })
      })
    }),

  updateStatus: authedProcedure
    .input(z.object({ id: z.string(), status: z.enum(["OPEN", "WON", "LOST"]) }))
    .mutation(async ({ input }) => {
      return prisma.$transaction(async (tx) => {
        const deal = await findDeal(tx, input.id)
        const targetStage = deal.stage?.kind === input.status
          ? deal.stage
          : await tx.pipelineStage.findFirst({
              where: { kind: input.status },
              orderBy: { order: "asc" },
            })
        if (!targetStage) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Нет этапа для выбранного статуса — настройте воронку" })
        }
        const updated = await tx.deal.updateMany({
          where: { id: input.id, updatedAt: deal.updatedAt },
          data: {
            stageId: targetStage.id,
            ...stateForStage(targetStage.kind, deal),
            updatedAt: new Date(Math.max(Date.now(), deal.updatedAt.getTime() + 1)),
          },
        })
        if (updated.count !== 1) {
          throw new TRPCError({ code: "CONFLICT", message: DEAL_CHANGED })
        }
        return tx.deal.findUniqueOrThrow({ where: { id: input.id } })
      })
    }),

  delete: adminProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ ctx, input }) =>
      prisma.$transaction(async (tx) => {
        const before = await tx.deal.findUnique({
          where: { id: input.id },
          select: {
            id: true,
            title: true,
            value: true,
            currency: true,
            status: true,
            stageId: true,
            companyId: true,
            contactId: true,
            ownerId: true,
            closedAt: true,
            createdAt: true,
          },
        })
        const deleted = await tx.deal.delete({ where: { id: input.id } })
        if (before) {
          await recordAudit(tx, ctx, {
            action: "deal.delete",
            entityType: "Deal",
            entityId: before.id,
            before: {
              title: before.title,
              value: auditDecimal(before.value),
              currency: before.currency,
              status: before.status,
              stageId: before.stageId,
              companyId: before.companyId,
              contactId: before.contactId,
              ownerId: before.ownerId,
              closedAt: auditDate(before.closedAt),
              createdAt: auditDate(before.createdAt),
            },
          })
        }
        return deleted
      })
    ),
})
