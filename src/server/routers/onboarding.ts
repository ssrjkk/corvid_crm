import { z } from "zod"
import { router, anonymousProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import { bootstrapFirstAdmin } from "../user-admin"
import { LIMITS, passwordSchema, requiredEmailSchema, requiredText } from "../validation"

/**
 * Мастер первого запуска (V39 «Доступ»).
 *
 * Публичная регистрация в better-auth выключена: CRM не должна отдавать
 * данные любому, кто нашёл адрес. Единственное анонимное действие —
 * создание САМОГО ПЕРВОГО администратора, и только пока база пуста.
 * После этого мастер закрывается навсегда (проверка внутри транзакции).
 */
export const onboardingRouter = router({
  status: anonymousProcedure.query(async () => {
    const users = await prisma.user.count()
    return { needsSetup: users === 0 }
  }),

  createFirstAdmin: anonymousProcedure
    .input(
      z.object({
        name: requiredText("имя", LIMITS.shortName),
        email: requiredEmailSchema,
        password: passwordSchema,
      })
    )
    .mutation(async ({ input }) => bootstrapFirstAdmin(input)),
})
