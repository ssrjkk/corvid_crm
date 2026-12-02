import { z } from "zod"
import { router, authedProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import { LeadStatus } from "@/generated/prisma/client"

/**
 * Заявки из verso (POST /api/webhooks/verso) — входящий поток: их создаёт
 * только вебхук, поэтому у роутера нет create/update/delete. Клиенту доступно
 * чтение (это и есть закрытие дефекта «лид write-only») и смена статуса —
 * рабочий процесс квалификации заявки.
 */
export const leadsRouter = router({
  getAll: authedProcedure.query(async () => {
    return prisma.lead.findMany({
      include: { contact: true, deal: true },
      orderBy: { createdAt: "desc" },
    })
  }),

  setStatus: authedProcedure
    .input(z.object({ id: z.string(), status: z.nativeEnum(LeadStatus) }))
    .mutation(async ({ input }) => {
      return prisma.lead.update({
        where: { id: input.id },
        data: { status: input.status },
      })
    }),
})
