import { TRPCError } from "@trpc/server"
import { passwordProblem } from "./validation"

/**
 * Проверка политики пароля на сервере.
 *
 * Живёт здесь, а не в zod-схеме: правило зависит от личности владельца
 * (email/имя), которой у схемы ввода нет. Один код отказа (`BAD_REQUEST`)
 * и один русский текст на все входы: создание сотрудника, сброс пароля
 * админом, смена своего пароля и мастер первого запуска.
 */
export function assertPasswordPolicy(
  password: string,
  identity: { email?: string | null; name?: string | null },
): void {
  const problem = passwordProblem(password, identity)
  if (problem) throw new TRPCError({ code: "BAD_REQUEST", message: problem })
}
