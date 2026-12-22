import { z } from "zod"
import { router, anonymousProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import { bootstrapFirstAdmin, setupTokenRequired } from "../user-admin"
import { LIMITS, passwordSchema, requiredEmailSchema, requiredText } from "../validation"
import { assertPasswordPolicy } from "../password-policy"

/**
 * Мастер первого запуска (V39 «Доступ»).
 *
 * Публичная регистрация в better-auth выключена: CRM не должна отдавать
 * данные любому, кто нашёл адрес. Анонимных процедуры две: `status` отдаёт
 * `{ needsSetup }` — «установка не завершена», и ни одной записи; `createFirstAdmin`
 * создаёт САМОГО ПЕРВОГО администратора, и только пока база пуста (проверка в транзакции).
 */
export const onboardingRouter = router({
  status: anonymousProcedure.query(async () => {
    const users = await prisma.user.count()
    return {
      needsSetup: users === 0,
      // Показывать поле кода нужно и тогда, когда сервер ещё не настроен:
      // иначе владелец заполнит форму и получит отказ без объяснения.
      setupTokenRequired: setupTokenRequired(),
    }
  }),

  createFirstAdmin: anonymousProcedure
    .input(
      z.object({
        name: requiredText("имя", LIMITS.shortName),
        email: requiredEmailSchema,
        password: passwordSchema,
        setupToken: z.string().max(200).optional(),
      })
    )
    .mutation(({ input }) => {
      assertPasswordPolicy(input.password, input)
      return bootstrapFirstAdmin(input)
    }),
})
