import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { router, authedProcedure, adminProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import { StageKind, type Prisma } from "@/generated/prisma/client"
import { isUniqueViolation } from "../invoice-number"
import { hexColorSchema, requiredText } from "../validation"
import { recordAudit } from "../audit"
import { STAGES_MAX, BOARD_DEAL_LIMIT } from "@/lib/list-limits"

/**
 * Одинаковые имена этапов ломают шаблоны и путают воронку. Сравниваем без
 * учёта регистра: «Оплата» и «оплата» для менеджера — один и тот же этап.
 */
const STAGE_NAME_TAKEN = "Этап с таким названием уже есть"

async function assertStageNameFree(tx: Prisma.TransactionClient, name: string, exceptId?: string) {
  const normalized = name.trim().toLowerCase()
  const stages = await tx.pipelineStage.findMany({ select: { id: true, name: true } })
  const duplicate = stages.some(
    (stage) => stage.id !== exceptId && stage.name.trim().toLowerCase() === normalized
  )
  if (duplicate) {
    throw new TRPCError({
      code: "CONFLICT",
      message: STAGE_NAME_TAKEN,
    })
  }
}

/**
 * P2002 по PipelineStage_name_key — это гонка: проверка выше прочитала список
 * этапов до вставки второго запроса. Без этой обёртки второй createStage дал бы
 * «Внутренняя ошибка» вместо того же русского CONFLICT.
 */
function rethrowStageNameConflict(error: unknown): never {
  if (isUniqueViolation(error)) {
    throw new TRPCError({ code: "CONFLICT", message: STAGE_NAME_TAKEN })
  }
  throw error
}

export const pipelineRouter = router({
  /**
   * Доске нужны id, название, цвет, тип и порядок этапа плюс по сделке — id,
   * заголовок, сумма, валюта, имя компании и имя контакта. `include: true`
   * тянул в каждый ответ письмо, телефон, адрес, сайт и заметки ВСЕХ компаний и
   * контактов воронки (V27 «ресурсы»: payload = то, что читает экран).
   */
  getStages: authedProcedure.query(async () => {
    const stages = await prisma.pipelineStage.findMany({
      // id — тай-брейкер: этапы с одинаковым order не должны менять местами
      // между запросами, иначе доска «прыгает» без единой правки.
      orderBy: [{ order: "asc" }, { id: "asc" }],
      select: {
        id: true,
        name: true,
        color: true,
        kind: true,
        order: true,
        deals: {
          // Потолок на этап: доска не грузит всю базу сделок. Свежие сверху,
          // id — тай-брейкер при равном updatedAt.
          orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
          take: BOARD_DEAL_LIMIT,
          select: {
            id: true,
            title: true,
            value: true,
            currency: true,
            company: { select: { name: true } },
            contact: { select: { firstName: true, lastName: true } },
          },
        },
        _count: { select: { deals: true } },
      },
    })
    // Полное число отдельным полем: UI показывает «Ещё N», а не притворяется,
    // что на этапе ровно `deals.length` сделок.
    return stages.map(({ _count, ...stage }) => ({ ...stage, dealCount: _count.deals }))
  }),

  createStage: adminProcedure
    .input(
      z.object({
        name: requiredText("название этапа"),
        order: z.number().int().min(0, "Порядок — неотрицательное число").max(1000).default(0),
        color: hexColorSchema,
        kind: z.nativeEnum(StageKind).default(StageKind.OPEN),
      })
    )
    .mutation(async ({ input }) => {
      try {
        return await prisma.$transaction(async (tx) => {
          // Потолок проверяется до записи и внутри транзакции: два админа
          // не могут одновременно перешагнуть его парой «остался один слот».
          const count = await tx.pipelineStage.count()
          if (count >= STAGES_MAX) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `Этапов уже ${STAGES_MAX} — больше воронка не примет. Удалите пустой этап`,
            })
          }
          await assertStageNameFree(tx, input.name)
          return tx.pipelineStage.create({ data: input })
        })
      } catch (error) {
        rethrowStageNameConflict(error)
      }
    }),

  updateStage: adminProcedure
    .input(
      z.object({
        id: z.string(),
        name: requiredText("название этапа").optional(),
        color: hexColorSchema,
        kind: z.nativeEnum(StageKind).optional(),
      })
    )
    .mutation(async ({ input }) => {
      const { id, ...data } = input
      try {
        return await prisma.$transaction(async (tx) => {
          const stage = await tx.pipelineStage.findUnique({
            where: { id },
            select: { id: true, kind: true },
          })
          if (!stage) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Этап не найден — обновите страницу" })
          }
          if (data.name) await assertStageNameFree(tx, data.name, id)
          const updated = await tx.pipelineStage.update({ where: { id }, data })
          if (data.kind && data.kind !== stage.kind) {
            const now = Date.now()
            let afterId: string | undefined
            // Читаем версии порциями внутри той же транзакции. Общий updatedAt
            // мог бы откатить версию после нескольких правок в одну миллисекунду.
            for (;;) {
              const deals = await tx.deal.findMany({
                where: {
                  stageId: id,
                  ...(data.kind === StageKind.OPEN ? {} : { status: { not: data.kind } }),
                  ...(afterId ? { id: { gt: afterId } } : {}),
                },
                select: { id: true, updatedAt: true },
                orderBy: { id: "asc" },
                take: 200,
              })
              if (deals.length === 0) break
              for (const deal of deals) {
                const changed = await tx.deal.updateMany({
                  where: { id: deal.id, updatedAt: deal.updatedAt },
                  data: {
                    status: data.kind,
                    closedAt: data.kind === StageKind.OPEN ? null : new Date(now),
                    updatedAt: new Date(Math.max(now, deal.updatedAt.getTime() + 1)),
                  },
                })
                if (changed.count !== 1) {
                  throw new TRPCError({
                    code: "CONFLICT",
                    message: "Сделка уже изменена. Откройте её заново и повторите правку.",
                  })
                }
              }
              afterId = deals[deals.length - 1].id
            }
          }
          return updated
        })
      } catch (error) {
        rethrowStageNameConflict(error)
      }
    }),

  /** Перестановка: передаётся полный порядок id этапов. */
  reorderStages: adminProcedure
    .input(z.object({ ids: z.array(z.string()).min(1) }))
    .mutation(async ({ input }) => {
      return prisma.$transaction(async (tx) => {
        const existing = await tx.pipelineStage.findMany({ select: { id: true } })
        const existingIds = new Set(existing.map((stage) => stage.id))
        const uniqueIds = new Set(input.ids)
        if (
          uniqueIds.size !== input.ids.length ||
          input.ids.length !== existing.length ||
          input.ids.some((id) => !existingIds.has(id))
        ) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Список этапов устарел — обновите страницу",
          })
        }
        for (const [index, id] of input.ids.entries()) {
          await tx.pipelineStage.update({ where: { id }, data: { order: index } })
        }
        return tx.pipelineStage.findMany({ orderBy: { order: "asc" } })
      })
    }),

  /** Удаление разрешено только для пустого этапа. */
  deleteStage: adminProcedure.input(z.object({ id: z.string() })).mutation(({ ctx, input }) => {
    return prisma.$transaction(async (tx) => {
      const stage = await tx.pipelineStage.findUnique({
        where: { id: input.id },
        select: { id: true, name: true, kind: true, order: true, color: true },
      })
      if (!stage) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Этап не найден — обновите страницу" })
      }
      const dealsCount = await tx.deal.count({ where: { stageId: input.id } })
      if (dealsCount > 0) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `На этапе ${dealsCount} сделок — сначала перенесите их`,
        })
      }
      const deleted = await tx.pipelineStage.delete({ where: { id: input.id } })
      await recordAudit(tx, ctx, {
        action: "stage.delete",
        entityType: "PipelineStage",
        entityId: stage.id,
        before: {
          name: stage.name,
          kind: stage.kind,
          order: stage.order,
          color: stage.color,
        },
      })
      return deleted
    })
  }),

  initDefault: adminProcedure.mutation(async () => {
    return prisma.$transaction(async (tx) => {
      const count = await tx.pipelineStage.count()
      if (count > 0) return { created: 0 }
      await tx.pipelineStage.createMany({
        data: [
          { name: "Новая", order: 0, color: "#94a3b8", kind: StageKind.OPEN },
          { name: "Переговоры", order: 1, color: "#3b82f6", kind: StageKind.OPEN },
          { name: "Договор", order: 2, color: "#f59e0b", kind: StageKind.OPEN },
          { name: "Выиграна", order: 3, color: "#10b981", kind: StageKind.WON },
          { name: "Проиграна", order: 4, color: "#ef4444", kind: StageKind.LOST },
        ],
      })
      return { created: 5 }
    })
  }),
})
