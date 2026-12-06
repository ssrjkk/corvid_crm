import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { router, authedProcedure, adminProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import { StageKind } from "@/generated/prisma/client"
import { isUniqueViolation } from "../invoice-number"
import { hexColorSchema, requiredText } from "../validation"

/**
 * Одинаковые имена этапов ломают шаблоны и путают воронку. Сравниваем без
 * учёта регистра: «Оплата» и «оплата» для менеджера — один и тот же этап.
 */
const STAGE_NAME_TAKEN = "Этап с таким названием уже есть"

async function assertStageNameFree(name: string, exceptId?: string) {
  const normalized = name.trim().toLowerCase()
  const stages = await prisma.pipelineStage.findMany({ select: { id: true, name: true } })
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
    return prisma.pipelineStage.findMany({
      orderBy: { order: "asc" },
      select: {
        id: true,
        name: true,
        color: true,
        kind: true,
        order: true,
        deals: {
          select: {
            id: true,
            title: true,
            value: true,
            currency: true,
            company: { select: { name: true } },
            contact: { select: { firstName: true, lastName: true } },
          },
        },
      },
    })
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
      await assertStageNameFree(input.name)
      try {
        return await prisma.pipelineStage.create({ data: input })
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
      const stage = await prisma.pipelineStage.findUnique({
        where: { id },
        select: { id: true, kind: true },
      })
      if (!stage) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Этап не найден — обновите страницу" })
      }
      if (data.name) await assertStageNameFree(data.name, id)

      try {
        return await prisma.$transaction(async (tx) => {
          const updated = await tx.pipelineStage.update({ where: { id }, data })
          // Тип этапа — источник истины для статуса сделок. При смене типа
          // приводим статусы уже стоящих здесь сделок, иначе доска и аналитика
          // разойдутся (карточка «Успех», а сделка всё ещё OPEN).
          if (data.kind && data.kind !== stage.kind) {
            await tx.deal.updateMany({
              where: { stageId: id },
              data: {
                status: data.kind,
                closedAt: data.kind === StageKind.OPEN ? null : new Date(),
              },
            })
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
      const existing = await prisma.pipelineStage.findMany({ select: { id: true } })
      const existingIds = new Set(existing.map((stage) => stage.id))
      const uniqueIds = new Set(input.ids)
      // Устаревший или неполный список (другая вкладка удалила этап) раньше
      // молча оставлял часть этапов со старым order и дырами в порядке.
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
      await prisma.$transaction(
        input.ids.map((id, index) =>
          prisma.pipelineStage.update({ where: { id }, data: { order: index } })
        )
      )
      return prisma.pipelineStage.findMany({ orderBy: { order: "asc" } })
    }),

  /** Удаление разрешено только для пустого этапа. */
  deleteStage: adminProcedure.input(z.object({ id: z.string() })).mutation(async ({ input }) => {
    const stage = await prisma.pipelineStage.findUnique({ where: { id: input.id }, select: { id: true } })
    if (!stage) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Этап не найден — обновите страницу" })
    }
    const dealsCount = await prisma.deal.count({ where: { stageId: input.id } })
    if (dealsCount > 0) {
      throw new TRPCError({
        code: "CONFLICT",
        message: `На этапе ${dealsCount} сделок — сначала перенесите их`,
      })
    }
    return prisma.pipelineStage.delete({ where: { id: input.id } })
  }),

  initDefault: adminProcedure.mutation(async () => {
    const count = await prisma.pipelineStage.count()
    if (count > 0) return { created: 0 }
    // Цвета этапов — данные пользователя (не UI-хардкод): хранятся как hex,
    // т.к. <input type="color"> принимает только hex. Рендер использует токен-фолбэк.
    await prisma.pipelineStage.createMany({
      data: [
        { name: "Новая", order: 0, color: "#94a3b8", kind: StageKind.OPEN },
        { name: "Переговоры", order: 1, color: "#3b82f6", kind: StageKind.OPEN },
        { name: "Договор", order: 2, color: "#f59e0b", kind: StageKind.OPEN },
        { name: "Выиграна", order: 3, color: "#10b981", kind: StageKind.WON },
        { name: "Проиграна", order: 4, color: "#ef4444", kind: StageKind.LOST },
      ],
    })
    return { created: 5 }
  }),
})
