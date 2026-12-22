import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { hashPassword, verifyPassword } from "better-auth/crypto"
import { router, protectedProcedure, adminProcedure, accountProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import { UserRole } from "@/generated/prisma/client"
import { createManagedUser } from "../user-admin"
import { assigneeSelect } from "../list-query"
import { LIMITS, passwordSchema, requiredEmailSchema, requiredText } from "../validation"
import { auditDate, recordAudit } from "../audit"
import { assertPasswordPolicy } from "../password-policy"
import { consume, PASSWORD_WINDOW, RATE_LIMIT_MESSAGE, resetKey } from "@/lib/rate-limit"

/**
 * Потолок справочника исполнителей. Больше — не помещается в селект формы,
 * и там же показывается настоящая численность (`total`), а не иллюзия, что
 * список полный.
 */
const ASSIGNABLE_MAX = 200

/**
 * Вход по паролю — единственный провайдер аккаунтов этой установки: и мастер
 * первого запуска, и ADMIN, и seed-demo создают строку `credential`.
 * Сброс/смена пароля ищут именно её, а не «первую попавшуюся» учётку OAuth.
 */
const CREDENTIAL_PROVIDER = "credential"
const NO_PASSWORD_MESSAGE =
  "У аккаунта не настроен вход по паролю — попросите администратора сбросить пароль"

function credentialAccount(userId: string) {
  return prisma.account.findFirst({
    where: { userId, providerId: CREDENTIAL_PROVIDER },
    select: { id: true, password: true },
  })
}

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
          const updated = await tx.user.update({
            where: { id: input.id },
            data: { disabledAt: null },
            select,
          })
          await recordAudit(tx, ctx, {
            action: "user.activate",
            entityType: "User",
            entityId: target.id,
            before: { disabledAt: auditDate(target.disabledAt) },
            after: { disabledAt: null },
          })
          return { ...updated, sessionsRevoked: 0 }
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
        const updated = await tx.user.update({
          where: { id: input.id },
          data: { disabledAt: new Date() },
          select,
        })
        await recordAudit(tx, ctx, {
          action: "user.deactivate",
          entityType: "User",
          entityId: target.id,
          before: { disabledAt: auditDate(target.disabledAt), role: target.role },
          after: {
            disabledAt: auditDate(updated.disabledAt),
            role: updated.role,
            sessionsRevoked: revoked.count,
          },
        })
        return { ...updated, sessionsRevoked: revoked.count }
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
    .mutation(({ ctx, input }) => {
      assertPasswordPolicy(input.password, input)
      return createManagedUser(input, {
        onCreated: (tx, created) =>
          recordAudit(tx, ctx, {
            action: "user.create",
            entityType: "User",
            entityId: created.id,
            after: {
              name: created.name,
              email: created.email,
              role: created.role,
            },
          }),
      })
    }),

  /**
   * Смена собственного пароля. Старый пароль обязателен: сессии живут 7 дней,
   * и украденная вкладка не должна давать смену пароля без знания текущего.
   *
   * Остальные сессии отзываются в той же транзакции: после смены пароля старая
   * украденная сессия не должна доживать до истечения cookie. Текущая сессия
   * остаётся, иначе пользователь выкинул бы сам себя на экран входа.
   */
  changePassword: accountProcedure
    .input(
      z.object({
        currentPassword: z
          .string()
          .min(1, "Введите текущий пароль")
          .max(128, "Пароль — не длиннее 128 символов"),
        newPassword: passwordSchema,
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Окно по id пользователя: украденная сессия не должна перебирать
      // текущий пароль, а смена адреса не даёт нового бюджета.
      const gate = consume("password-change", ctx.user.id, PASSWORD_WINDOW)
      if (!gate.allowed) {
        throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: RATE_LIMIT_MESSAGE })
      }
      assertPasswordPolicy(input.newPassword, ctx.user)
      if (input.currentPassword === input.newPassword) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Новый пароль совпадает с текущим — придумайте другой",
        })
      }
      const account = await credentialAccount(ctx.user.id)
      if (!account?.password) {
        throw new TRPCError({ code: "BAD_REQUEST", message: NO_PASSWORD_MESSAGE })
      }
      if (!(await verifyPassword({ hash: account.password, password: input.currentPassword }))) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Текущий пароль неверен" })
      }

      // Хеш считается до транзакции: scrypt намеренно медленный, и держать
      // блокировку записи всё это время незачем.
      const passwordHash = await hashPassword(input.newPassword)
      const currentSessionId = ctx.session?.session.id
      const revoked = await prisma.$transaction(async (tx) => {
        await tx.account.update({ where: { id: account.id }, data: { password: passwordHash } })
        const deleted = await tx.session.deleteMany({
          where: {
            userId: ctx.user.id,
            ...(currentSessionId ? { id: { not: currentSessionId } } : {}),
          },
        })
        await recordAudit(tx, ctx, {
          action: "user.password_change",
          entityType: "User",
          entityId: ctx.user.id,
          after: { sessionsRevoked: deleted.count },
        })
        return deleted
      })
      // Успех сбрасывает окно: честный пользователь не копит прошлые отказы.
      resetKey("password-change", ctx.user.id)
      return { sessionsRevoked: revoked.count }
    }),

  /**
   * «Выйти на всех других устройствах». Текущая сессия остаётся: иначе кнопка
   * внутри приложения выкидывала бы на /sign-in, что неотличимо от выхода.
   */
  revokeSessions: accountProcedure.mutation(async ({ ctx }) => {
    const currentSessionId = ctx.session?.session.id
    const revoked = await prisma.$transaction(async (tx) => {
      const deleted = await tx.session.deleteMany({
        where: {
          userId: ctx.user.id,
          ...(currentSessionId ? { id: { not: currentSessionId } } : {}),
        },
      })
      await recordAudit(tx, ctx, {
        action: "user.sessions_revoke",
        entityType: "User",
        entityId: ctx.user.id,
        after: { sessionsRevoked: deleted.count },
      })
      return deleted
    })
    return { sessionsRevoked: revoked.count }
  }),

  /**
   * Сброс пароля сотруднику администратором. Старый пароль не нужен и не
   * показывается; все сессии сотрудника завершаются — иначе новый пароль не
   * защищает от того, кто уже вошёл со старым.
   *
   * Собственный аккаунт сюда не пускается: администратор, забывший пароль, не
   * сможет войти и позвать себя же. Свой пароль меняется через «Безопасность».
   */
  resetPassword: adminProcedure
    .input(z.object({ id: z.string(), password: passwordSchema }))
    .mutation(async ({ ctx, input }) => {
      if (input.id === ctx.user.id) {
        throw new TRPCError({
          code: "CONFLICT",
          message: "Свой пароль меняйте в разделе «Безопасность» — сброс для себя не нужен",
        })
      }
      const passwordHash = await hashPassword(input.password)
      return prisma.$transaction(async (tx) => {
        const target = await tx.user.findUnique({
          where: { id: input.id },
          select: { id: true, email: true },
        })
        if (!target) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Пользователь не найден — обновите страницу",
          })
        }
        // Политика знает email цели только здесь; отказ откатывает транзакцию.
        assertPasswordPolicy(input.password, target)
        const account = await tx.account.findFirst({
          where: { userId: target.id, providerId: CREDENTIAL_PROVIDER },
          select: { id: true },
        })
        if (!account) {
          throw new TRPCError({ code: "BAD_REQUEST", message: NO_PASSWORD_MESSAGE })
        }
        await tx.account.update({ where: { id: account.id }, data: { password: passwordHash } })
        const revoked = await tx.session.deleteMany({ where: { userId: target.id } })
        await recordAudit(tx, ctx, {
          action: "user.password_reset",
          entityType: "User",
          entityId: target.id,
          after: { email: target.email, sessionsRevoked: revoked.count },
        })
        return { id: target.id, email: target.email, sessionsRevoked: revoked.count }
      })
    }),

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
        const updated = await tx.user.update({
          where: { id: input.id },
          data: { role: input.role },
          select: { id: true, role: true },
        })
        await recordAudit(tx, ctx, {
          action: "user.role",
          entityType: "User",
          entityId: target.id,
          before: { role: target.role },
          after: { role: updated.role },
        })
        return updated
      })
    }),
})
