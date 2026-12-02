import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { auth } from "@/lib/auth"
import { AUTH_ROUTES, decideGuard, isPublicRoute } from "@/lib/route-guard"

/**
 * Граница маршрутов: настоящая проверка сессии, а не наличие cookie.
 *
 * Выбор места (волна 5, план §2): оставлено в proxy, а не перенесено в
 * серверный layout. Причина измерена, а не угадана — `proxy.md` из доков
 * установленной Next 16 (01-app/03-api-reference/03-file-conventions,
 * строка 255): «Proxy defaults to using the Node.js runtime. The `runtime`
 * config option is not available in Proxy files». Значит `auth.api.getSession`
 * с Prisma-адаптером на better-sqlite3 здесь работает, а перенос в
 * `(dashboard)/layout.tsx` под `cacheComponents: true` сделал бы группу
 * динамической и потребовала бы `headers()` во всех обёрнутых страницах.
 *
 * Прежняя проверка смотрела только на наличие `better-auth.session_token`,
 * поэтому подделанная или устаревшая cookie давала гостю оболочку дашборда,
 * а на `/leads` — «Загрузка…» ~5 s до редиректа (побочный замер волны 2).
 * Теперь решение принимает `decideGuard` по факту валидной сессии; список
 * публичных маршрутов замкнут, всё остальное закрыто по умолчанию.
 *
 * Стоимость: один чтение в БД на незакрытый запрос. Cookie-префильтр ниже
 * снимает эту стоимость для гостя — редирект без обращения к базе.
 */
const SESSION_COOKIE_NAMES = [
  "better-auth.session_token",
  "__Secure-better-auth.session_token",
] as const

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl

  const isAuthRoute = (AUTH_ROUTES as readonly string[]).includes(pathname)
  // Публичная страница вне входа не требует сессии вовсе — для неё нет и чтения БД.
  const needsSession = isAuthRoute || !isPublicRoute(pathname)
  const hasSessionCookie = SESSION_COOKIE_NAMES.some(
    (name) => request.cookies.get(name)?.value !== undefined
  )

  let hasSession = false
  if (needsSession && hasSessionCookie) {
    const session = await auth.api.getSession({ headers: request.headers })
    hasSession = session !== null
  }

  const decision = decideGuard(pathname, hasSession)
  if (decision.action === "redirect") {
    return NextResponse.redirect(new URL(decision.to, request.url))
  }

  return NextResponse.next()
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico).*)"],
}
