import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { router, authedProcedure, adminProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import { requiredText } from "../validation"
import { LIMITS, listPageSchema } from "../validation"
import { listPage } from "../list-query"
import { isUniqueViolation } from "../invoice-number"
import { recordAudit } from "../audit"

/**
 * V32 «Универсальность»: управление кастомными полями (свойства сущностей).
 * Определяет админ — как этапы воронки. Определения читают все (формы должны
 * уметь показать поля), править — только админ.
 *
 * Тип поля ПОСЛЕ создания не меняется: смена TEXT→NUMBER молча ломала бы
 * уже сохранённые значения. Нужен другой тип — удалить поле и создать заново.
 */

const entityTypeSchema = z.enum(["DEAL", "COMPANY", "CONTACT"])
const fieldTypeSchema = z.enum(["TEXT", "NUMBER", "DATE", "SELECT"])

const optionsSchema = z
  .array(z.string().trim().min(1, "Пустой вариант недопустим").max(100, "Вариант — до 100 символов"))
  .min(1, "Для списка нужен хотя бы один вариант")
  .max(50, "Вариантов — не больше 50")

function friendlyCreateError(error: unknown): never {
  if (isUniqueViolation(error)) {
    throw new TRPCError({ code: "CONFLICT", message: "Поле с таким названием уже есть" })
  }
  throw error
}

export const customFieldsRouter = router({
  getAll: authedProcedure
    .input(listPageSchema.extend({ entityType: entityTypeSchema.optional() }).optional())
    .query(async ({ input }) => {
      const where = input?.entityType ? { entityType: input.entityType } : undefined
      return listPage(
        input,
        (page) =>
          prisma.customField.findMany({
            where,
            orderBy: [{ order: "asc" }, { createdAt: "asc" }],
            take: page.take,
            skip: page.skip,
          }),
        () => prisma.customField.count({ where }),
      )
    }),

  create: adminProcedure
    .input(
      z.object({
        entityType: entityTypeSchema,
        label: requiredText("название поля", LIMITS.customFieldLabel),
        type: fieldTypeSchema,
        options: optionsSchema.optional(),
        order: z.number().int().min(0, "Порядок — неотрицательное число").max(1000).default(0),
      })
    )
    .mutation(async ({ input }) => {
      const options = input.type === "SELECT" ? input.options : undefined
      if (input.type === "SELECT" && !options) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Для списка нужен хотя бы один вариант" })
      }
      try {
        return await prisma.customField.create({
          data: {
            entityType: input.entityType,
            label: input.label,
            type: input.type,
            options,
            order: input.order,
          },
        })
      } catch (error) {
        friendlyCreateError(error)
      }
    }),

  update: adminProcedure
    .input(
      z.object({
        id: z.string(),
        label: requiredText("название поля", LIMITS.customFieldLabel).optional(),
        options: optionsSchema.optional(),
        order: z.number().int().min(0, "Порядок — неотрицательное число").max(1000).optional(),
      })
    )
    .mutation(async ({ input }) => {
      const { id, label, options, order } = input
      const field = await prisma.customField.findUnique({ where: { id } })
      if (!field) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Поле не найдено — обновите страницу" })
      }

      try {
        return await prisma.$transaction(async (tx) => {
          const updated = await tx.customField.update({
            where: { id },
            data: {
              ...(label !== undefined && { label }),
              ...(options !== undefined && { options }),
              ...(order !== undefined && { order }),
            },
          })

          // Сузили список вариантов → значения вне списка теряют смысл:
          // удаляем их у ВСЕХ сущностей в той же транзакции. Раньше чистились
          // только сделки, а у компаний/контактов оставались «мёртвые» варианты.
          if (field.type === "SELECT" && options !== undefined) {
            const stale = { fieldId: id, value: { notIn: options } }
            await tx.dealFieldValue.deleteMany({ where: stale })
            await tx.companyFieldValue.deleteMany({ where: stale })
            await tx.contactFieldValue.deleteMany({ where: stale })
          }
          return updated
        })
      } catch (error) {
        friendlyCreateError(error)
      }
    }),

  /**
   * Перестановка внутри одной сущности: передаётся полный порядок id полей
   * этой сущности (как у этапов). Неполный/устаревший список отклоняется,
   * иначе часть полей оставалась с прежним order и дырами.
   */
  reorder: adminProcedure
    .input(
      z.object({
        entityType: entityTypeSchema,
        ids: z.array(z.string()).min(1),
      })
    )
    .mutation(async ({ input }) => {
      const existing = await prisma.customField.findMany({
        where: { entityType: input.entityType },
        select: { id: true },
      })
      const existingIds = new Set(existing.map((field) => field.id))
      const uniqueIds = new Set(input.ids)
      if (
        uniqueIds.size !== input.ids.length ||
        input.ids.length !== existing.length ||
        input.ids.some((id) => !existingIds.has(id))
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Список полей устарел — обновите страницу",
        })
      }
      await prisma.$transaction(
        input.ids.map((id, index) =>
          prisma.customField.update({ where: { id }, data: { order: index } })
        )
      )
      return prisma.customField.findMany({ orderBy: [{ order: "asc" }, { createdAt: "asc" }] })
    }),

  /**
   * Сдвиг на одного соседа без полного списка id. `reorder` честен (неполный
   * список отклоняется), но форма настроек знает только первую страницу, и на
   * списке длиннее страницы её кнопки «выше/ниже» гарантированно упёрлись бы в
   * «Список полей устарел». Здесь клиент называет поле и направление — остальное
   * решает сервер внутри одной транзакции.
   *
   * Номера переставляются как позиции отсортированной последовательности, а не
   * свапом двух значений `order`: у полей, созданных с одинаковым `order`, свап
   * оставил бы дубль, и список показал бы прежний порядок.
   */
  move: adminProcedure
    .input(
      z.object({
        entityType: entityTypeSchema,
        id: z.string().min(1, "Нужен id поля"),
        direction: z.union([z.literal(-1), z.literal(1)]),
      })
    )
    .mutation(async ({ input }) => {
      return prisma.$transaction(async (tx) => {
        const rows = await tx.customField.findMany({
          where: { entityType: input.entityType },
          select: { id: true, order: true },
          orderBy: [{ order: "asc" }, { createdAt: "asc" }],
        })
        const index = rows.findIndex((row) => row.id === input.id)
        if (index < 0) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Поле уже удалено — обновите страницу",
          })
        }
        const target = index + input.direction
        if (target < 0 || target >= rows.length) {
          return { changed: false, total: rows.length }
        }
        const sequence = rows.slice()
        ;[sequence[index], sequence[target]] = [sequence[target], sequence[index]]
        await Promise.all(
          sequence.flatMap((row, position) =>
            row.order === position
              ? []
              : [tx.customField.update({ where: { id: row.id }, data: { order: position } })]
          )
        )
        return { changed: true, total: rows.length }
      })
    }),

  /** Удаление каскадом убирает и сохранённые значения (FK onDelete: Cascade). */
  delete: adminProcedure.input(z.object({ id: z.string() })).mutation(({ ctx, input }) =>
    prisma.$transaction(async (tx) => {
      const field = await tx.customField.findUnique({
        where: { id: input.id },
        select: {
          id: true,
          label: true,
          entityType: true,
          type: true,
          order: true,
          createdAt: true,
        },
      })
      if (!field) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Поле не найдено — обновите страницу" })
      }
      const deleted = await tx.customField.delete({ where: { id: input.id } })
      await recordAudit(tx, ctx, {
        action: "custom_field.delete",
        entityType: "CustomField",
        entityId: field.id,
        before: {
          label: field.label,
          entityType: field.entityType,
          type: field.type,
          order: field.order,
          createdAt: field.createdAt.toISOString(),
        },
      })
      return deleted
    })
  ),
})
