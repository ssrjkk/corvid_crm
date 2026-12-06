import { initTRPC, TRPCError } from "@trpc/server"
import superjson from "superjson"
import type { UserRole } from "@/generated/prisma/client"
import { trpcToastMessage } from "./error-format"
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

const requireUser = t.middleware(({ ctx, next }) => {
  if (!ctx.user) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Требуется авторизация",
    })
  }

  return next({
    ctx: {
      ...ctx,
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

  return next({ ctx: { ...ctx, role } })
})

// Every read requires a session; mutations additionally require MANAGER or ADMIN.
export const protectedProcedure = t.procedure.use(requireUser).use(enforceWriteAccess)

// Имя publicProcedure удалено намеренно: оно звучало как "без авторизации",
// хотя всегда требовало сессию. Читать/писать могут только залогиненные;
// мутации — только MANAGER/ADMIN (см. enforceWriteAccess выше).
export const authedProcedure = protectedProcedure

// Destructive operations are reserved for administrators.
export const adminProcedure = t.procedure.use(requireUser).use(({ ctx, next }) => {
  const role = (ctx.user as SessionUser).role ?? "VIEWER"

  if (role !== "ADMIN") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Только администратор может выполнять это действие",
    })
  }

  return next({ ctx: { ...ctx, role } })
})

/**
 * Исключение ровно для мастера первого запуска: в пустой базе ещё нет
 * сессии, которую можно требовать. Каждая процедура с этим билдером обязана
 * сама проверять, что пользователей нет; для обычных чтений/мутаций есть
 * authedProcedure и adminProcedure.
 */
export const anonymousProcedure = t.procedure

export const router = t.router
export const createCallerFactory = t.createCallerFactory
export const createTRPCRouter = t.router
export const mergeRouters = t.mergeRouters
export const middleware = t.middleware
export const procedure = t.procedure
