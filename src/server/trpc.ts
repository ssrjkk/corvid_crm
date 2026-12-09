import { initTRPC, TRPCError } from "@trpc/server"
import superjson from "superjson"
import type { UserRole } from "@/generated/prisma/client"
import { trpcToastMessage } from "./error-format"
import { prismaErrorToTRPC } from "./prisma-error"
import type { Context } from "./context"
// Русская локаль zod — включить ДО создания схем роутеров (см. zod-ru.ts).
import "./zod-ru"

const t = initTRPC.context<Context>().create({
  transformer: superjson,
  // Форматтер для пути HTTP/клиент: тосты показывают shape.message.
  // Провал валидации (cause = ZodError) → русские читаемые сообщения;
  // INTERNAL → общий текст, причина уходит в лог сервера.
  errorFormatter({ shape, error }) {
    if (error.code === "INTERNAL_SERVER_ERROR") {
      console.error("[tRPC] INTERNAL", error.cause)
    }
    return {
      ...shape,
      message: trpcToastMessage({
        code: error.code,
        message: shape.message,
        cause: error.cause,
      }),
    }
  },
})

type SessionUser = NonNullable<Context["user"]> & { role?: UserRole }

/**
 * Ошибки Prisma получают контракт tRPC до формата ответа: отсутствующая запись
 * и внешний ключ — ожидаемые исходы, а не сбой сервера (src/server/prisma-error.ts).
 * Стоит первым на всех билдерах, поэтому чинит разом всю матрицу процедур.
 *
 * `next()` в tRPC v11 не бросает: резолверный провал приходит как
 * `{ ok: false, error }` (проверено прогоном — try/catch вокруг `next()` не
 * срабатывал ни разу). Бросаем отсюда сами: tRPC пропускает TRPCError через
 * `getTRPCErrorFromUnknown` без изменений.
 */
const mapPrismaErrors = t.middleware(async ({ next }) => {
  const result = await next()
  if (!result.ok) {
    const mapped = prismaErrorToTRPC(result.error)
    if (mapped) throw mapped
  }
  return result
})

const base = t.procedure.use(mapPrismaErrors)

/**
 * `next({ ctx })` в tRPC сливается с входящим контекстом, а не заменяет его,
 * поэтому мидлвар дописывает ровно то, что меняет. Разворот `{ ...ctx, … }`
 * здесь вреден: у отдельного `t.middleware` тип входящего контекста шире
 * реального, и разворот затирает сужение из `requireUser` — резолвер снова
 * получает `user: User | null`. Проверено на типах: с `{ ...ctx, role }`
 * `npx tsc --noEmit` падает на `activities.ts:46`, где автор берется из сессии.
 */
const requireUser = t.middleware(({ ctx, next }) => {
  if (!ctx.user) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Требуется авторизация",
    })
  }

  return next({
    ctx: {
      user: ctx.user as SessionUser,
    },
  })
})

const enforceWriteAccess = t.middleware(({ ctx, type, next }) => {
  const role = (ctx.user as SessionUser).role ?? "VIEWER"

  if (type === "mutation" && role === "VIEWER") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Пользователь с ролью VIEWER может только читать данные",
    })
  }

  return next({ ctx: { role } })
})

// Every read requires a session; mutations additionally require MANAGER or ADMIN.
export const protectedProcedure = base.use(requireUser).use(enforceWriteAccess)

/**
 * Личные действия аккаунта, доступные любой роли: смена собственного пароля и
 * завершение чужих сессий. Это не запись в CRM, поэтому правило «VIEWER только
 * читает» здесь неприменимо — иначе наблюдатель не смог бы даже сменить
 * выданный администратором пароль.
 */
export const accountProcedure = base.use(requireUser)

// Имя publicProcedure удалено намеренно: оно звучало как "без авторизации",
// хотя всегда требовало сессию. Читать/писать могут только залогиненные;
// мутации — только MANAGER/ADMIN (см. enforceWriteAccess выше).
export const authedProcedure = protectedProcedure

// Destructive operations are reserved for administrators.
export const adminProcedure = base.use(requireUser).use(({ ctx, next }) => {
  const role = ctx.user.role ?? "VIEWER"

  if (role !== "ADMIN") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Только администратор может выполнять это действие",
    })
  }

  return next({ ctx: { role } })
})

/**
 * Исключение ровно для мастера первого запуска: в пустой базе ещё нет
 * сессии, которую можно требовать. Каждая процедура с этим билдером обязана
 * сама проверять, что пользователей нет; для обычных чтений/мутаций есть
 * authedProcedure и adminProcedure.
 */
export const anonymousProcedure = base

export const router = t.router
export const createCallerFactory = t.createCallerFactory
export const createTRPCRouter = t.router
export const mergeRouters = t.mergeRouters
export const middleware = t.middleware
export const procedure = base
