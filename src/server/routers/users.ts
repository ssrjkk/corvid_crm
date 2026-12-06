import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { router, protectedProcedure, adminProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import { UserRole } from "@/generated/prisma/client"
import { createManagedUser } from "../user-admin"
import { LIMITS, passwordSchema, requiredEmailSchema, requiredText } from "../validation"

/**
 * Пользователи и роли (V39 «Доступ»).
 * Читать список и менять роли может только ADMIN: это управление доступом
 * ко всем данным CRM, а не рядовая операция менеджера.
 */
export const usersRouter = router({
  me: protectedProcedure.query(({ ctx }) => {
    const user = ctx.user as typeof ctx.user & {
      role?: "ADMIN" | "MANAGER" | "VIEWER"
    }

    return {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role ?? "VIEWER",
    }
  }),

  list: adminProcedure.query(async () => {
    return prisma.user.findMany({
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        createdAt: true,
      },
      orderBy: [{ role: "asc" }, { createdAt: "asc" }],
    })
  }),

  create: adminProcedure
    .input(
      z.object({
        name: requiredText("имя", LIMITS.shortName),
        email: requiredEmailSchema,
        password: passwordSchema,
        role: z.nativeEnum(UserRole).default(UserRole.VIEWER),
      })
    )
    .mutation(async ({ input }) => createManagedUser(input)),

  setRole: adminProcedure
    .input(z.object({ id: z.string(), role: z.nativeEnum(UserRole) }))
    .mutation(async ({ ctx, input }) => {
      // Проверка «последний админ» и запись — в одной транзакции: иначе два
      // одновременных понижения разных админов могли оба пройти проверку и
      // оставить систему без администратора.
      return prisma.$transaction(async (tx) => {
        const target = await tx.user.findUnique({
          where: { id: input.id },
          select: { id: true, role: true },
        })
        if (!target) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Пользователь не найден — обновите страницу",
          })
        }
        if (target.role === input.role) return target
        if (target.id === ctx.user.id && input.role !== UserRole.ADMIN) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "Нельзя понизить собственный аккаунт — попросите другого администратора",
          })
        }
        if (target.role === UserRole.ADMIN) {
          const admins = await tx.user.count({ where: { role: UserRole.ADMIN } })
          if (admins <= 1) {
            throw new TRPCError({
              code: "CONFLICT",
              message: "В системе должен остаться хотя бы один администратор",
            })
          }
        }
        return tx.user.update({
          where: { id: input.id },
          data: { role: input.role },
          select: { id: true, role: true },
        })
      })
    }),
})
