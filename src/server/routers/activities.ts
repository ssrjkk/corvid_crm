import { z } from "zod"
import { router, authedProcedure, adminProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import { ActivityType } from "@/generated/prisma/client"
import { LIMITS, listPageSchema, optionalText, requiredText } from "../validation"
import { listPage } from "../list-query"

export const activitiesRouter = router({
  getAll: authedProcedure.input(listPageSchema.optional()).query(async ({ input }) => {
    return listPage(
      input,
      (page) =>
        prisma.activity.findMany({
          include: {
            deal: true,
            contact: true,
            user: true,
          },
          orderBy: { createdAt: "desc" },
          take: page.take,
          skip: page.skip,
        }),
      () => prisma.activity.count(),
    )
  }),

  create: authedProcedure
    .input(
      z.object({
        type: z.nativeEnum(ActivityType).default(ActivityType.NOTE),
        title: optionalText(LIMITS.title),
        content: requiredText("содержание"),
        dealId: z.string().optional(),
        contactId: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      return prisma.activity.create({ data: input })
    }),

  delete: adminProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input }) => {
      return prisma.activity.delete({ where: { id: input.id } })
    }),
})
