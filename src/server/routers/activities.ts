import { z } from "zod"
import { router, authedProcedure, adminProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import { ActivityType } from "@/generated/prisma/client"
import { LIMITS, listPageSchema, optionalText, requiredText } from "../validation"
import { authorSelect, listPage } from "../list-query"

export const activitiesRouter = router({
  getAll: authedProcedure.input(listPageSchema.optional()).query(async ({ input }) => {
    return listPage(
      input,
      (page) =>
        prisma.activity.findMany({
          include: {
            deal: true,
            contact: true,
            user: { select: authorSelect },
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
        // Содержание заметки — текст, а не заголовок: лимит `title` обрезал
        // абзац итогов звонка на 200 символах (замер: 201 символ → 400
        // «Содержание — до 200 символов»).
        content: requiredText("содержание", LIMITS.text),
        dealId: z.string().optional(),
        contactId: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      // Автор пишется из сессии, а не из ввода: поле `userId` в схеме было бы
      // подсказом, чью активность подделать. Без него таймлайн никогда не
      // показывает «Автор: …» (src/components/detail/activity-timeline.tsx:44),
      // и история сделки остаётся без лица. Вебхук verso пишет систему
      // активность без автора — там пользователя нет по определению.
      return prisma.activity.create({ data: { ...input, userId: ctx.user.id } })
    }),

  delete: adminProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input }) => {
      return prisma.activity.delete({ where: { id: input.id } })
    }),
})
