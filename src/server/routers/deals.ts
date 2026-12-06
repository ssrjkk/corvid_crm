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
  optionalText,
  optionalNullableTagsSchema,
  tagsSchema,
  titleSchema,
} from "../validation"
import { resolveFieldValues } from "../custom-fields"
import { buildExport, listPage, withCustomFieldColumns } from "../list-query"
import { createdAtWindow, valueWindow } from "../filters"
import { EXPORT_ROW_MAX } from "@/lib/list-limits"
import { dealStatusLabels, dayKeyInZone } from "@/lib/labels"
import { roundMoney } from "@/lib/money"
import { CustomEntityType, DealStatus, StageKind } from "@/generated/prisma/client"
import type { Prisma } from "@/generated/prisma/client"

/**
 * Фильтры списка сделок (W4): раньше `useMemo` на странице резал весь массив
 * после того, как он приехал целиком. Состав предикатов перенесён дословно —
 * статус, окно по локальным суткам создания, окно по сумме.
 */
const dealsFilterSchema = instantRangeSchema
  .merge(amountRangeSchema)
  .extend({ status: z.nativeEnum(DealStatus).optional() })

const dealsListSchema = listPageSchema.merge(dealsFilterSchema)

/** Выгрузка делит предикат со списком: «экспорт = то, что на экране» (W4). */
const dealsExportSchema = dealsFilterSchema.merge(exportRequestSchema)

function dealsWhere(input: z.infer<typeof dealsFilterSchema> | undefined): Prisma.DealWhereInput {
  const createdAt = createdAtWindow(input ?? {})
  const value = valueWindow(input ?? {})
  return {
    ...(input?.status ? { status: input.status } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(value ? { value } : {}),
  }
}

/** Статус сделки, который задаёт тип этапа (OPEN/WON/LOST). */
function statusForStage(kind: StageKind): "OPEN" | "WON" | "LOST" {
  return kind === StageKind.WON ? "WON" : kind === StageKind.LOST ? "LOST" : "OPEN"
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
            company: true,
            contact: true,
            owner: true,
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
      return prisma.deal.findUnique({
        where: { id: input.id },
        include: {
          stage: true,
          company: true,
          contact: true,
          owner: true,
          // Значения кастомных полей — в порядке, заданном админом.
          customFields: {
            orderBy: { field: { order: "asc" } },
            include: { field: true },
          },
          tasks: {
            include: { assignee: true },
            orderBy: { createdAt: "desc" },
          },
          activities: {
            include: { user: true, contact: true },
            orderBy: { createdAt: "desc" },
          },
          project: true,
        },
      })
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
        stageId: z.string().optional(),
        tags: tagsSchema,
        fields: customFieldValuesSchema.optional(),
      })
    )
    .mutation(async ({ input }) => {
      const { fields, ...data } = input
      let stageId = data.stageId
      if (!stageId) {
        // Put new deals on the first pipeline stage so they show up on the board.
        const firstStage = await prisma.pipelineStage.findFirst({ orderBy: { order: "asc" } })
        stageId = firstStage?.id
      }
      const stage = stageId
        ? await prisma.pipelineStage.findUnique({ where: { id: stageId } })
        : null
      if (stageId && !stage) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Этап не найден — обновите страницу",
        })
      }
      // Сделка, созданная сразу в успешном/провальном этапе, не должна
      // оставаться OPEN: статус и closedAt выводятся из типа этапа.
      const status = stage ? statusForStage(stage.kind) : "OPEN"
      // Значения проверяются до записи; транзакция откатывает сделку целиком,
      // если хоть одно значение невалидно — «полусделка» невозможна.
      const rows = fields
        ? await resolveFieldValues(CustomEntityType.DEAL, fields)
        : []
      return prisma.$transaction(async (tx) => {
        const deal = await tx.deal.create({
          data: {
            ...data,
            stageId,
            status,
            closedAt: status === "OPEN" ? null : new Date(),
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
      const { id, fields, ...data } = input
      // fields: undefined — не трогаем значения (CSV-импорт и точечные правки
      // полей не присылают его); массив — заменить целиком.
      const rows = fields
        ? await resolveFieldValues(CustomEntityType.DEAL, fields)
        : null
      return prisma.$transaction(async (tx) => {
        const deal = await tx.deal.update({ where: { id }, data })
        if (rows) {
          await tx.dealFieldValue.deleteMany({ where: { dealId: id } })
          if (rows.length > 0) {
            await tx.dealFieldValue.createMany({
              data: rows.map((row) => ({ ...row, dealId: id })),
            })
          }
        }
        return deal
      })
    }),

  updateStage: authedProcedure
    .input(z.object({ id: z.string(), stageId: z.string() }))
    .mutation(async ({ input }) => {
      const stage = await prisma.pipelineStage.findUnique({ where: { id: input.stageId } })
      if (!stage) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Этап не найден — обновите страницу" })
      }
      const status = statusForStage(stage.kind)
      return prisma.deal.update({
        where: { id: input.id },
        data: {
          stageId: input.stageId,
          status,
          closedAt: status === "OPEN" ? null : new Date(),
        },
      })
    }),

  /**
   * Ручная смена статуса из списка/карточки. Держим доску согласованной:
   * WON/LOST переносит сделку в первый этап соответствующего типа, OPEN —
   * обратно в первый обычный этап (если он есть).
   */
  updateStatus: authedProcedure
    .input(z.object({ id: z.string(), status: z.enum(["OPEN", "WON", "LOST"]) }))
    .mutation(async ({ input }) => {
      const deal = await prisma.deal.findUnique({
        where: { id: input.id },
        select: { id: true, stage: { select: { kind: true } } },
      })
      if (!deal) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Сделка не найдена — обновите страницу" })
      }
      const targetKind =
        input.status === "WON"
          ? StageKind.WON
          : input.status === "LOST"
            ? StageKind.LOST
            : StageKind.OPEN
      const targetStage =
        deal.stage?.kind === targetKind
          ? undefined
          : await prisma.pipelineStage.findFirst({
              where: { kind: targetKind },
              orderBy: { order: "asc" },
              select: { id: true },
            })
      return prisma.deal.update({
        where: { id: input.id },
        data: {
          status: input.status,
          ...(targetStage ? { stageId: targetStage.id } : {}),
          closedAt: input.status !== "OPEN" ? new Date() : null,
        },
      })
    }),

  delete: adminProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input }) => {
      return prisma.deal.delete({ where: { id: input.id } })
    }),
})
