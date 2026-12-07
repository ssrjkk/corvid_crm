import { betterAuth } from "better-auth"
import { prismaAdapter } from "better-auth/adapters/prisma"
import { prisma } from "./prisma"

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
})
