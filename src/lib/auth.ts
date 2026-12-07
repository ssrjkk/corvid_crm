import { betterAuth, APIError } from "better-auth"
import { prismaAdapter } from "better-auth/adapters/prisma"
import { prisma } from "./prisma"
import { trustedProxyIpHeader } from "./rate-limit"

const authSecret = process.env.BETTER_AUTH_SECRET
if (!authSecret || authSecret.length < 32 || /\s/u.test(authSecret)) {
  throw new Error(
    "BETTER_AUTH_SECRET обязателен: минимум 32 символа без пробельных символов; сгенерируй `npx auth secret` (см. README)"
  )
}

const configuredURL = process.env.BETTER_AUTH_URL
if (process.env.NODE_ENV === "production" && !configuredURL) {
  throw new Error("BETTER_AUTH_URL обязателен в production (см. README)")
}

const baseURL = configuredURL ?? "http://localhost:3000"
let authURL: URL
try {
  authURL = new URL(baseURL)
} catch {
  throw new Error("BETTER_AUTH_URL должен быть абсолютным HTTP(S) URL (см. README)")
}
if (
  !/^https?:\/\//i.test(baseURL) || /[\s\\]/u.test(baseURL) ||
  !["http:", "https:"].includes(authURL.protocol) ||
  authURL.username || authURL.password || authURL.search || authURL.hash
) {
  throw new Error("BETTER_AUTH_URL должен быть HTTP(S) URL без учётных данных, query и fragment")
}
const isLoopback = authURL.hostname === "localhost" || authURL.hostname === "[::1]" ||
  /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(authURL.hostname)
if (process.env.NODE_ENV === "production" && authURL.protocol !== "https:" && !isLoopback) {
  throw new Error("BETTER_AUTH_URL в production требует HTTPS; HTTP разрешён только для loopback")
}

export const DISABLED_ACCOUNT_MESSAGE = "Учётная запись отключена администратором"

/**
 * Лимитер входа better-auth читает СВОЙ список заголовков адреса; по умолчанию
 * это x-forwarded-for, левое значение которого пишет любой клиент. Политика
 * доверия одна с src/lib/rate-limit.ts, но строже: x-forwarded-for разбор
 * цепочки требует ещё и списка `trustedProxies`, которого у single-node
 * установки нет — поэтому при таком заголовке адресу не доверяем вовсе, и
 * better-auth ключует всех в один общий бюджет входа (ключ `no-trusted-ip`).
 * Хуже для per-IP удобства, лучше для перебора: смена заголовка не выдаёт
 * новый лимит.
 */
const proxyHeader = trustedProxyIpHeader()
export const authIpHeaders = proxyHeader === "x-real-ip" ? ["x-real-ip"] : []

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
  secret: authSecret,
  baseURL: authURL.href,
  // Host и x-forwarded-proto принадлежат запросу, а не конфигурации доверия.
  trustedOrigins: [authURL.origin],
  session: {
    expiresIn: 60 * 60 * 24 * 7, // 7 days
  },
  advanced: {
    ipAddress: { ipAddressHeaders: authIpHeaders },
  },
  rateLimit: {
    // Как и наш лимитер tRPC, это бюджет одного процесса, не кластера.
    // Правила зафиксированы явно: дефолты better-auth — это то, что меняется
    // вместе с зависимостью, а бюджет входа менять молча нельзя.
    enabled: process.env.NODE_ENV === "production",
    window: 60,
    max: 20,
    customRules: {
      "/sign-in/email": { window: 10, max: 3 },
      "/sign-in": { window: 10, max: 3 },
    },
  },
  databaseHooks: {
    session: {
      create: {
        /**
         * Отключённый админом пользователь не получает НОВОЙ сессии. Старую
         * отзывает `users.setActive`, а `src/server/context.ts` не пропускает
         * её даже если строка сессии ещё жива: вход и уже открытый доступ
         * проверяют один и тот же флаг в одной и той же базе.
         */
        before: async (session) => {
          const target = session.userId
            ? await prisma.user.findUnique({
                where: { id: session.userId },
                select: { disabledAt: true },
              })
            : null
          if (target?.disabledAt) {
            throw new APIError("FORBIDDEN", {
              message: DISABLED_ACCOUNT_MESSAGE,
              code: "USER_DISABLED",
            })
          }
        },
      },
    },
  },
})
