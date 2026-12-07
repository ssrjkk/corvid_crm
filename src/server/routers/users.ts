import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { router, protectedProcedure, adminProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import { UserRole } from "@/generated/prisma/client"
import { createManagedUser } from "../user-admin"
import { assigneeSelect } from "../list-query"
import { LIMITS, passwordSchema, requiredEmailSchema, requiredText } from "../validation"

/**
 * Потолок справочника исполнителей. Больше — не помещается в селект формы,
 * и там же показывается настоящая численность (`total`), а не иллюзия, что
 * список полный.
 */
const ASSIGNABLE_MAX = 200

/**
 * Пользователи и роли (V39 «Доступ»).
 * Читать список и менять роли может только ADMIN: это управление доступом
 * ко всем данным CRM, а не рядовая операция менеджера.
 */
export const usersRouter = router({
  me: protectedProcedure.query(({ ctx }) => {
    return {
      id: ctx.user.id,
      name: ctx.user.name,
      email: ctx.user.email,
      role: ctx.user.role ?? "VIEWER",
    }
  }),

  list: adminProcedure.query(async () => {
    return prisma.user.findMany({
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        disabledAt: true,
        createdAt: true,
      },
      orderBy: [{ role: "asc" }, { createdAt: "asc" }],
    })
  }),

  /**
   * Отключение сотрудника (волна D): доступ теряется, история CRM остаётся.
   *
   * Три слоя, потому что «отключил — и вкладка закрылась» должно быть верно
   * всегда: отзыв строк сессий в этой же транзакции, проверка `disabledAt`
   * в `src/server/context.ts` на каждом запросе и отказ на создании новой
   * сессии в `src/lib/auth.ts`.
   *
   * Понижение до VIEWER отключением не является: VIEWER продолжает читать всю
   * базу. Поэтому процедура отдельная, а не ещё одно значение роли.
   */
  setActive: adminProcedure
    .input(z.object({ id: z.string(), active: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const select = {
        id: true,
        name: true,
        email: true,
        role: true,
        disabledAt: true,
      } as const
      return prisma.$transaction(async (tx) => {
        const target = await tx.user.findUnique({
          where: { id: input.id },
          select: { ...select, role: true },
        })
        if (!target) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Пользователь не найден — обновите страницу",
          })
        }
        if (input.active) {
          if (!target.disabledAt) return { ...target, sessionsRevoked: 0 }
          return {
            ...(await tx.user.update({
              where: { id: input.id },
              data: { disabledAt: null },
              select,
            })),
            sessionsRevoked: 0,
          }
        }
        if (target.disabledAt) return { ...target, sessionsRevoked: 0 }
        if (target.id === ctx.user.id) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "Нельзя отключить собственный аккаунт — попросите другого администратора",
          })
        }
        // «Последний админ» считается по ОТКЛЮЧЕННЫМ в том же чтении: иначе
        // отключение единственного активного админа оставило бы систему без
        // того, кто может включить её обратно.
        if (target.role === UserRole.ADMIN) {
          const activeAdmins = await tx.user.count({
            where: { role: UserRole.ADMIN, disabledAt: null },
          })
          if (activeAdmins <= 1) {
            throw new TRPCError({
              code: "CONFLICT",
              message: "В системе должен остаться хотя бы один активный администратор",
            })
          }
        }
        const revoked = await tx.session.deleteMany({ where: { userId: input.id } })
        return {
          ...(await tx.user.update({
            where: { id: input.id },
            data: { disabledAt: new Date() },
            select,
          })),
          sessionsRevoked: revoked.count,
        }
      })
    }),

  /**
   * Справочник исполнителей для назначения задач (волна F).
   *
   * Отдельная процедура, а не `users.list`: тот список показывает email и роли
   * и доступен только админу, а для назначения исполнителя чужая почта не
   * нужна. Отключённые пользователи исключены — назначить задачу тому, кто не
   * зайдёт, значит завести запись, которую никто не закроет.
   */
  assignable: protectedProcedure.query(async () => {
    const where = { disabledAt: null }
    const [items, total] = await Promise.all([
      prisma.user.findMany({
        where,
        select: assigneeSelect,
        orderBy: [{ name: "asc" }, { createdAt: "asc" }],
        take: ASSIGNABLE_MAX,
      }),
      prisma.user.count({ where }),
    ])
    return { items, total, limit: ASSIGNABLE_MAX }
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
