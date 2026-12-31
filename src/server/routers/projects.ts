import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { router, authedProcedure, adminProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import { ProjectStatus } from "@/generated/prisma/client"
import type { Prisma } from "@/generated/prisma/client"
import { assigneeSelect, buildExport, listPage } from "../list-query"
import { utcDayWindow } from "../filters"
import { EXPORT_ROW_MAX } from "@/lib/list-limits"
import { dayKeyInZone, isoDateOnly, projectStatusLabels } from "@/lib/labels"
import { auditDate, recordAudit } from "../audit"
import {
  exportRequestSchema,
  isoDaySchema,
  listPageSchema,
  optionalNullableDateStringSchema,
  optionalDateStringSchema,
  optionalText,
  requiredText,
} from "../validation"

const projectsFilterSchema = z.object({
  status: z.nativeEnum(ProjectStatus).optional(),
  deadlineFrom: isoDaySchema.optional(),
  deadlineTo: isoDaySchema.optional(),
})

const projectsListSchema = listPageSchema.merge(projectsFilterSchema)

/** Выгрузка делит предикат со списком (W4): строки за фильтрами, а не экран. */
const projectsExportSchema = projectsFilterSchema.merge(exportRequestSchema)

function projectsWhere(
  input: z.infer<typeof projectsFilterSchema> | undefined,
): Prisma.ProjectWhereInput {
  const deadline = utcDayWindow(input?.deadlineFrom, input?.deadlineTo)
  return {
    ...(input?.status ? { status: input.status } : {}),
    ...(deadline ? { deadline: { not: null, ...deadline } } : {}),
  }
}

export const projectsRouter = router({
  getAll: authedProcedure.input(projectsListSchema.optional()).query(async ({ input }) => {
    const where = projectsWhere(input)
    return listPage(
      input,
      (page) =>
        prisma.project.findMany({
          where,
          include: {
            // Список печатает только название сделки; полный ряд — в карточке.
            deal: { select: { id: true, title: true } },
            _count: { select: { tasks: true } },
          },
          orderBy: { createdAt: "desc" },
          take: page.take,
          skip: page.skip,
        }),
      () => prisma.project.count({ where }),
    )
  }),

  /** CSV проектов (W4): вся выборка за фильтрами, колонки совпадают с экраном. */
  exportCsv: authedProcedure.input(projectsExportSchema.optional()).query(async ({ input }) => {
    const where = projectsWhere(input)
    const zone = input?.timeZone ?? "UTC"
    const [projects, total] = await Promise.all([
      prisma.project.findMany({
        where,
        include: { deal: true, _count: { select: { tasks: true } } },
        orderBy: { createdAt: "desc" },
        take: EXPORT_ROW_MAX,
      }),
      prisma.project.count({ where }),
    ])
    return buildExport({
      filename: "projects.csv",
      header: ["Название", "Статус", "Сделка", "Старт", "Дедлайн", "Задач", "Создан"],
      rows: projects.map((project) => [
        project.name,
        projectStatusLabels[project.status] ?? project.status,
        project.deal?.title ?? "",
        isoDateOnly(project.startDate),
        isoDateOnly(project.deadline),
        project._count?.tasks ?? 0,
        // «Создан» — экранный день зрителя, а не гринвичский (дефект W2).
        dayKeyInZone(project.createdAt, zone),
      ]),
      total,
    })
  }),

  getById: authedProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ input }) => {
      return prisma.project.findUnique({
        where: { id: input.id },
        include: {
          deal: { include: { company: true, contact: true } },
          tasks: {
            include: { assignee: { select: assigneeSelect } },
            orderBy: { createdAt: "desc" },
          },
        },
      })
    }),

  create: authedProcedure
    .input(
      z.object({
        name: requiredText("название проекта"),
        description: optionalText(),
        dealId: z.string().min(1),
        startDate: optionalDateStringSchema,
        deadline: optionalDateStringSchema,
      })
    )
    .mutation(async ({ input }) => {
      const deal = await prisma.deal.findUnique({
        where: { id: input.dealId },
        select: { id: true },
      })
      if (!deal) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Сделка не найдена — обновите страницу",
        })
      }
      const existing = await prisma.project.findUnique({
        where: { dealId: input.dealId },
        select: { id: true },
      })
      if (existing) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "У этой сделки уже есть проект — откройте его в списке",
        })
      }
      try {
        return await prisma.project.create({
          data: {
            ...input,
            startDate: input.startDate ? new Date(input.startDate) : null,
            deadline: input.deadline ? new Date(input.deadline) : null,
          },
        })
      } catch (error) {
        // Гонка двух вкладок: уникальность dealId подтверждает та же ошибка,
        // но пользователь должен увидеть понятный конфликт, а не «Внутреннюю».
        if (
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          (error as { code?: unknown }).code === "P2002"
        ) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "У этой сделки уже есть проект — откройте его в списке",
          })
        }
        throw error
      }
    }),

  update: authedProcedure
    .input(
      z.object({
        id: z.string(),
        expectedUpdatedAt: z.date(),
        name: requiredText("название проекта").optional(),
        description: optionalText(),
        status: z.nativeEnum(ProjectStatus).optional(),
        startDate: optionalNullableDateStringSchema,
        deadline: optionalNullableDateStringSchema,
      })
    )
    .mutation(async ({ input }) => {
      const { id, expectedUpdatedAt, startDate, deadline, ...rest } = input
      return prisma.$transaction(async (tx) => {
        const current = await tx.project.findUnique({ where: { id }, select: { updatedAt: true } })
        if (!current) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Проект не найден — обновите страницу" })
        }
        const changed = "Проект уже изменён. Откройте его заново и повторите правку."
        if (current.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
          throw new TRPCError({ code: "CONFLICT", message: changed })
        }
        const updated = await tx.project.updateMany({
          where: { id, updatedAt: expectedUpdatedAt },
          data: {
            ...rest,
            startDate: startDate ? new Date(startDate) : startDate === null ? null : undefined,
            deadline: deadline ? new Date(deadline) : deadline === null ? null : undefined,
            updatedAt: new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1)),
          },
        })
        if (updated.count !== 1) {
          throw new TRPCError({ code: "CONFLICT", message: changed })
        }
        return tx.project.findUniqueOrThrow({ where: { id } })
      })
    }),

  delete: adminProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ ctx, input }) =>
      prisma.$transaction(async (tx) => {
        const before = await tx.project.findUnique({
          where: { id: input.id },
          select: {
            id: true,
            name: true,
            status: true,
            startDate: true,
            deadline: true,
            dealId: true,
            createdAt: true,
          },
        })
        const deleted = await tx.project.delete({ where: { id: input.id } })
        if (before) {
          await recordAudit(tx, ctx, {
            action: "project.delete",
            entityType: "Project",
            entityId: before.id,
            before: {
              name: before.name,
              status: before.status,
              startDate: auditDate(before.startDate),
              deadline: auditDate(before.deadline),
              dealId: before.dealId,
              createdAt: auditDate(before.createdAt),
            },
          })
        }
        return deleted
      })
    ),
})
