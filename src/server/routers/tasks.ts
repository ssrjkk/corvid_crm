import { z } from "zod"
import { router, authedProcedure, adminProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import { TaskStatus, Priority } from "@/generated/prisma/client"
import type { Prisma } from "@/generated/prisma/client"
import { listPage, buildExport } from "../list-query"
import { utcDayWindow } from "../filters"
import { EXPORT_ROW_MAX } from "@/lib/list-limits"
import { dayKeyInZone, isoDateOnly, priorityLabels, taskStatusLabels } from "@/lib/labels"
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
            deal: true,
            project: true,
            assignee: true,
          },
          orderBy: [{ status: "asc" }, { dueDate: "asc" }],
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
        include: { deal: true, project: true },
        orderBy: [{ status: "asc" }, { dueDate: "asc" }],
        take: EXPORT_ROW_MAX,
      }),
      prisma.task.count({ where }),
    ])
    return buildExport({
      filename: "tasks.csv",
      header: ["Название", "Описание", "Статус", "Приоритет", "Срок", "Сделка", "Проект", "Создана"],
      rows: tasks.map((task) => [
        task.title,
        task.description ?? "",
        taskStatusLabels[task.status] ?? task.status,
        priorityLabels[task.priority] ?? task.priority,
        isoDateOnly(task.dueDate),
        task.deal?.title ?? "",
        task.project?.name ?? "",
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
      return prisma.task.create({
        data: {
          ...input,
          dueDate: input.dueDate ? new Date(input.dueDate) : null,
        },
      })
    }),

  update: authedProcedure
    .input(
      z.object({
        id: z.string(),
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
      const { id, dueDate, status, ...rest } = input
      const data: Prisma.TaskUncheckedUpdateInput = { ...rest }
      if (dueDate !== undefined) {
        data.dueDate = dueDate ? new Date(dueDate) : null
      }
      if (status !== undefined) {
        data.status = status
        data.completedAt = status === TaskStatus.DONE ? new Date() : null
      }
      return prisma.task.update({
        where: { id },
        data,
      })
    }),

  updateStatus: authedProcedure
    .input(z.object({ id: z.string(), status: z.nativeEnum(TaskStatus) }))
    .mutation(async ({ input }) => {
      return prisma.task.update({
        where: { id: input.id },
        data: {
          status: input.status,
          completedAt: input.status === TaskStatus.DONE ? new Date() : null,
        },
      })
    }),

  delete: adminProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input }) => {
      return prisma.task.delete({ where: { id: input.id } })
    }),
})
