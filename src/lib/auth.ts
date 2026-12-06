import { betterAuth } from "better-auth"
import { prismaAdapter } from "better-auth/adapters/prisma"
import { APIError } from "better-auth/api"
import { prisma } from "./prisma"

// Секрет обязателен в ЛЮБОЙ среде, не только в production. Дефолтного значения
// здесь нет намеренно: сборка с секретом из открытого репозитория поднималась
// молча и выглядела рабочей, а куки таких сессий подделываются кем угодно —
// ровно то, от чего README обещает защищать (`next start` без env-переменной
// раньше падал только при NODE_ENV=production). Отсутствие секрета — ошибка при
// импорте модуля, а не предупреждение в логе.
const authSecret = process.env.BETTER_AUTH_SECRET
if (!authSecret) {
  throw new Error(
    "BETTER_AUTH_SECRET обязателен: сгенерируй `npx auth secret` и положи в .env (см. README)"
  )
}

/** Код отказа регистрации: по нему ruAuthError отдаёт русский текст в тосте. */
export const REGISTRATION_CLOSED_CODE = "SIGN_UP_CLOSED"

/** Чистое решение гейта: 0 пользователей → null, ≥1 → APIError(403). */
export function registrationError(userCount: number): APIError | null {
  return userCount > 0
    ? new APIError("FORBIDDEN", {
        message: "Sign-up is closed: an owner account already exists",
        code: REGISTRATION_CLOSED_CODE,
      })
    : null
}

export const auth = betterAuth({
  database: prismaAdapter(prisma, {
    provider: "sqlite",
  }),
  emailAndPassword: {
    enabled: true,
    /**
     * Публичная регистрация закрыта: иначе любой посетитель создавал бы
     * аккаунт и видел все данные CRM. Первого администратора создаёт
     * мастер первого запуска (/sign-up), остальных — админ в Настройках.
     */
    disableSignUp: true,
  },
  /**
   * Регистрация — бутстрап установки, а не постоянная дверь. Замер
   * 2026-12-01: в src/server/routers ни одна процедура не фильтрует данные по
   * ctx.user (единственное упоминание identity — users.me), то есть corvid
   * однопользовательский: второй аккаунт читает ВСЕ сделки, счета и контакты,
   * а по default-роли из prisma/schema.prisma (@default(ADMIN)) ещё и правит.
   * На живой прод-сборке с пустой базой два POST /api/auth/sign-up/email
   * подряд давали двух ADMIN — утверждение README «первый зарегистрированный
   * получает роль ADMIN» было ложью. Граница: пока пользователей нет, вход
   * свободен (иначе свежая установка не заводится); с первым же аккаунтом
   * регистрация закрывается. message — английский, как у всех ошибок
   * better-auth; русский текст подбирает RU_BY_CODE по коду (см. auth-errors).
   */
  databaseHooks: {
    user: {
      create: {
        before: async () => {
          const closed = registrationError(await prisma.user.count())
          if (closed) throw closed
        },
      },
    },
  },
  secret: authSecret,
  baseURL: process.env.BETTER_AUTH_URL || "http://localhost:3000",
  /**
   * V33 «Универсальность»: доверяем запросу его СВОЕГО origin (Host) — вход
   * работает с любого адреса, на котором открыто приложение. Чужие origins
   * по-прежнему отклоняются: список строится из Host самого запроса, поэтому
   * атакующий не может протащить свой origin (CSRF-защита не ослаблена).
   * Явно заданный BETTER_AUTH_URL продолжает работать как раньше.
   */
  trustedOrigins: (request) => {
    const host = request?.headers.get("host")
    if (!host) return []
    const proto =
      request?.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || "http"
    return [`${proto}://${host}`]
  },
  session: {
    expiresIn: 60 * 60 * 24 * 7, // 7 days
  },
})
