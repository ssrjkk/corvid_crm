import { router, adminProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import { listPage } from "../list-query"
import { listPageSchema } from "../validation"

/**
 * Журнал действий (P1). Только чтение и только ADMIN: записи создаются
 * транзакционно из мутаций (`src/server/audit.ts`), а процедур изменения или
 * удаления записей здесь нет — это и есть append-only на уровне API.
 */
export const auditRouter = router({
  list: adminProcedure.input(listPageSchema.optional()).query(({ input }) => {
    return listPage(
      input,
      (page) =>
        prisma.auditLog.findMany({
          include: {
            actor: { select: { id: true, name: true, email: true } },
          },
          // id — тай-брейкер: две записи в одну миллисекунду не должны
          // дублироваться или пропадать при листании.
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: page.take,
          skip: page.skip,
        }),
      () => prisma.auditLog.count(),
    )
  }),
})
