import { prisma } from "@/lib/prisma"
import { auth } from "@/lib/auth"
import { headers } from "next/headers"
import { TRPCError } from "@trpc/server"
import type { FetchCreateContextFnOptions } from "@trpc/server/adapters/fetch"
import { RATE_LIMIT_MESSAGE, TRPC_WINDOW, TRPC_GLOBAL_WINDOW, clientKey, consume } from "@/lib/rate-limit"

export const createContext = async (options?: Pick<FetchCreateContextFnOptions, "req" | "info">) => {
  const hdrs = options?.req.headers ?? await headers()
  // tRPC v11 передаёт разобранные процедуры в info.calls, не в строке URL.
  const cost = Math.max(1, options?.info.calls.length ?? 1)
  const now = Date.now()

  // Потолок потока — до `getSession`, то есть до любого обращения к БД: иначе
  // отказ самому ничего не экономит. Отказ рождается `TRPCError`, а не
  // рукописным JSON: `transformResult` на клиенте требует числовой `code` в
  // теле ошибки (node_modules/@trpc/client → `@trpc/server` transformResultInner),
  // и чужая форма дала бы «Unable to transform response from server» вместо
  // русского текста. Код `TOO_MANY_REQUESTS` сервер мапит в HTTP 429 сам.
  // Глобальный бюджет независим от ключей и списывается даже при отказе
  // per-key окна. Его нельзя вытеснить заполнением карты клиентских адресов.
  const globalGate = consume("trpc:global", "*", TRPC_GLOBAL_WINDOW, now, cost)
  if (!globalGate.allowed) {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: RATE_LIMIT_MESSAGE })
  }
  const gate = consume("trpc", clientKey(hdrs), TRPC_WINDOW, now, cost)
  if (!gate.allowed) {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: RATE_LIMIT_MESSAGE })
  }

  const session = await auth.api.getSession({
    headers: hdrs,
  })

  // Better Auth does not expose custom user columns by default, so read the
  // role from the database instead of trusting anything supplied by the client.
  // `disabledAt` читается здесь же: отзыв сессий при отключении — основной
  // механизм, но проверка флага в базе делает отказ независимым от того,
  // успела ли строка сессии удалиться (и от кэша сессий на будущее).
  const account = session?.user
    ? await prisma.user.findUnique({
        where: { id: session.user.id },
        select: { role: true, disabledAt: true },
      })
    : null
  const disabled = account?.disabledAt != null

  return {
    prisma,
    session: disabled ? null : session,
    user: session?.user && !disabled
      ? { ...session.user, role: account?.role ?? "VIEWER" }
      : null,
  }
}

export type Context = Awaited<ReturnType<typeof createContext>>
