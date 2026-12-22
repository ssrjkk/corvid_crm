import { z } from "zod"
import { TRPCError } from "@trpc/server"
import { router, authedProcedure, adminProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import { TaskStatus, Priority } from "@/generated/prisma/client"
import type { Prisma } from "@/generated/prisma/client"
import { assigneeSelect, listPage, buildExport } from "../list-query"
import { utcDayWindow } from "../filters"
import { EXPORT_ROW_MAX } from "@/lib/list-limits"
import { dayKeyInZone, isoDateOnly, priorityLabels, taskStatusLabels } from "@/lib/labels"
import { auditDate, recordAudit } from "../audit"
import {
  exportRequestSchema,
  isoDaySchema,
  listPageSchema,
  optionalNullableDateStringSchema,
  optionalNullableText,
  optionalDateStringSchema,
  optionalText,
  titleSchema,
} from "../validation"

const tasksFilterSchema = z.object({
  status: z.nativeEnum(TaskStatus).optional(),
  priority: z.nativeEnum(Priority).optional(),
  dueFrom: isoDaySchema.optional(),
  dueTo: isoDaySchema.optional(),
})

const tasksListSchema = listPageSchema.merge(tasksFilterSchema)
const TASK_CHANGED = "Задача уже изменена. Откройте её заново и повторите правку."

/**
 * Исполнителем может быть только активный сотрудник. Отключённого `users.list`
 * не показывает, но API принимает id напрямую, и без этой проверки задача
 * доставалась бы человеку, который в систему уже не войдёт: её никто не
 * закрыл бы, а счётчик открытых задач держал бы её вечно.
 */
async function assertAssignable(
  tx: Prisma.TransactionClient,
  assigneeId: string | null | undefined,
) {
  if (!assigneeId) return
  const target = await tx.user.findUnique({
    where: { id: assigneeId },
    select: { disabledAt: true },
  })
  if (!target) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Исполнитель не найден — обновите страницу" })
  }
  if (target.disabledAt) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Исполнитель отключён администратором — выберите другого",
    })
  }
}

/** Выгрузка делит предикат со списком (W4): строки за фильтрами, а не экран. */
const tasksExportSchema = tasksFilterSchema.merge(exportRequestSchema)

function tasksWhere(
  input: z.infer<typeof tasksFilterSchema> | undefined,
): Prisma.TaskWhereInput {
  const due = utcDayWindow(input?.dueFrom, input?.dueTo)
  return {
    ...(input?.status ? { status: input.status } : {}),
    ...(input?.priority ? { priority: input.priority } : {}),
    // Пустой срок из выборки выпадает и без фильтра: так вёл себя
    // клиентский предикат (нет даты — нет строки в окне), менять семантику
    // пагинация не вправе.
    ...(due ? { dueDate: { not: null, ...due } } : {}),
  }
}

export const tasksRouter = router({
  getAll: authedProcedure.input(tasksListSchema.optional()).query(async ({ input }) => {
    const where = tasksWhere(input)
    return listPage(
      input,
      (page) =>
        prisma.task.findMany({
          where,
          include: {
            // Список и доска печатают «Сделка: …» и «Проект: …» — id и имя.
            deal: { select: { id: true, title: true } },
            project: { select: { id: true, name: true } },
            assignee: { select: assigneeSelect },
          },
          orderBy: [{ status: "asc" }, { dueDate: "asc" }, { id: "asc" }],
          take: page.take,
          skip: page.skip,
        }),
      () => prisma.task.count({ where }),
    )
  }),

  /** CSV задач (W4): вся выборка за фильтрами, колонки совпадают с экраном. */
  exportCsv: authedProcedure.input(tasksExportSchema.optional()).query(async ({ input }) => {
    const where = tasksWhere(input)
    const zone = input?.timeZone ?? "UTC"
    const [tasks, total] = await Promise.all([
      prisma.task.findMany({
        where,
        include: { deal: true, project: true, assignee: { select: assigneeSelect } },
        orderBy: [{ status: "asc" }, { dueDate: "asc" }],
        take: EXPORT_ROW_MAX,
      }),
      prisma.task.count({ where }),
    ])
    return buildExport({
      filename: "tasks.csv",
      header: ["Название", "Описание", "Статус", "Приоритет", "Срок", "Сделка", "Проект", "Исполнитель", "Создана"],
      rows: tasks.map((task) => [
        task.title,
        task.description ?? "",
        taskStatusLabels[task.status] ?? task.status,
        priorityLabels[task.priority] ?? task.priority,
        isoDateOnly(task.dueDate),
        task.deal?.title ?? "",
        task.project?.name ?? "",
        task.assignee?.name ?? "",
        // «Создана» — экранный день зрителя, а не гринвичский: иначе колонка
        // расходится с той же датой в списке (дефект W2).
        dayKeyInZone(task.createdAt, zone),
      ]),
      total,
    })
  }),

  create: authedProcedure
    .input(
      z.object({
        title: titleSchema,
        description: optionalText(),
        dueDate: optionalDateStringSchema,
        priority: z.nativeEnum(Priority).default(Priority.MEDIUM),
        dealId: z.string().optional(),
        projectId: z.string().optional(),
        assigneeId: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      // Чтение флага и запись — одной транзакцией: между двумя отдельными
      // обращениями админ успевает отключить сотрудника, и задача повисает на
      // исполнителе, который в систему больше не войдёт (тот же класс гонок,
      // что в пунктах 6 аудита).
      return prisma.$transaction(async (tx) => {
        await assertAssignable(tx, input.assigneeId)
        return tx.task.create({
          data: {
            ...input,
            dueDate: input.dueDate ? new Date(input.dueDate) : null,
          },
        })
      })
    }),

  update: authedProcedure
    .input(
      z.object({
        id: z.string(),
        expectedUpdatedAt: z.date(),
        title: titleSchema.optional(),
        // Nullable, а не просто optional: optional не умеет «очистить поле», и
        // описание, набранное однажды, осталось бы в задаче навсегда.
        description: optionalNullableText(),
        status: z.nativeEnum(TaskStatus).optional(),
        priority: z.nativeEnum(Priority).optional(),
        dueDate: optionalNullableDateStringSchema,
        assigneeId: z.string().optional().nullable(),
        // Перевыпуск задачи между сделкой/проектом — то, для чего карточка
        // правки существует; null отвязывает, undefined оставляет как было.
        dealId: z.string().optional().nullable(),
        projectId: z.string().optional().nullable(),
      })
    )
    .mutation(async ({ input }) => {
      const { id, expectedUpdatedAt, dueDate, status, ...rest } = input
      return prisma.$transaction(async (tx) => {
        const current = await tx.task.findUnique({ where: { id } })
        if (!current) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Задача не найдена" })
        }
        if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
          throw new TRPCError({ code: "CONFLICT", message: TASK_CHANGED })
        }
        await assertAssignable(tx, rest.assigneeId)
        const now = Date.now()
        const data: Prisma.TaskUncheckedUpdateManyInput = {
          ...rest,
          updatedAt: new Date(Math.max(now, current.updatedAt.getTime() + 1)),
        }
        if (dueDate !== undefined) {
          data.dueDate = dueDate ? new Date(dueDate) : null
        }
        if (status !== undefined) {
          data.status = status
          data.completedAt = status === TaskStatus.DONE
            ? current.status === TaskStatus.DONE ? current.completedAt : new Date(now)
            : null
        }
        const updated = await tx.task.updateMany({
          where: { id, updatedAt: expectedUpdatedAt },
          data,
        })
        if (updated.count !== 1) {
          throw new TRPCError({ code: "CONFLICT", message: TASK_CHANGED })
        }
        return tx.task.findUniqueOrThrow({ where: { id } })
      })
    }),

  updateStatus: authedProcedure
    .input(z.object({ id: z.string(), status: z.nativeEnum(TaskStatus) }))
    .mutation(async ({ input }) => {
      return prisma.$transaction(async (tx) => {
        const current = await tx.task.findUnique({ where: { id: input.id } })
        if (!current) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Задача не найдена" })
        }
        const now = Date.now()
        const updated = await tx.task.updateMany({
          where: { id: input.id, updatedAt: current.updatedAt },
          data: {
            status: input.status,
            completedAt: input.status === TaskStatus.DONE
              ? current.status === TaskStatus.DONE ? current.completedAt : new Date(now)
              : null,
            updatedAt: new Date(Math.max(now, current.updatedAt.getTime() + 1)),
          },
        })
        if (updated.count !== 1) {
          throw new TRPCError({ code: "CONFLICT", message: TASK_CHANGED })
        }
        return tx.task.findUniqueOrThrow({ where: { id: input.id } })
      })
    }),

  delete: adminProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ ctx, input }) =>
      prisma.$transaction(async (tx) => {
        const before = await tx.task.findUnique({
          where: { id: input.id },
          select: {
            id: true,
            title: true,
            status: true,
            priority: true,
            dueDate: true,
            dealId: true,
            projectId: true,
            assigneeId: true,
            createdAt: true,
          },
        })
        const deleted = await tx.task.delete({ where: { id: input.id } })
        if (before) {
          await recordAudit(tx, ctx, {
            action: "task.delete",
            entityType: "Task",
            entityId: before.id,
            before: {
              title: before.title,
              status: before.status,
              priority: before.priority,
              dueDate: auditDate(before.dueDate),
              dealId: before.dealId,
              projectId: before.projectId,
              assigneeId: before.assigneeId,
              createdAt: auditDate(before.createdAt),
            },
          })
        }
        return deleted
      })
    ),
})
