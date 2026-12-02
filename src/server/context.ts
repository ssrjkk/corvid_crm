import { prisma } from "@/lib/prisma"
import { auth } from "@/lib/auth"
import { headers } from "next/headers"
import { TRPCError } from "@trpc/server"
import { RATE_LIMIT_MESSAGE, TRPC_WINDOW, clientKey, consume } from "@/lib/rate-limit"

export const createContext = async () => {
  const hdrs = await headers()

  // Потолок потока — до `getSession`, то есть до любого обращения к БД: иначе
  // отказ самому ничего не экономит. Отказ рождается `TRPCError`, а не
  // рукописным JSON: `transformResult` на клиенте требует числовой `code` в
  // теле ошибки (node_modules/@trpc/client → `@trpc/server` transformResultInner),
  // и чужая форма дала бы «Unable to transform response from server» вместо
  // русского текста. Код `TOO_MANY_REQUESTS` сервер мапит в HTTP 429 сам.
  const gate = consume("trpc", clientKey(hdrs), TRPC_WINDOW)
  if (!gate.allowed) {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: RATE_LIMIT_MESSAGE })
  }

  const session = await auth.api.getSession({
    headers: hdrs,
  })

  // Better Auth does not expose custom user columns by default, so read the
  // role from the database instead of trusting anything supplied by the client.
  const role = session?.user
    ? (
        await prisma.user.findUnique({
          where: { id: session.user.id },
          select: { role: true },
        })
      )?.role ?? "VIEWER"
    : null

  return {
    prisma,
    session,
    user: session?.user ? { ...session.user, role } : null,
  }
}

export type Context = Awaited<ReturnType<typeof createContext>>
