import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TRPCError } from "@trpc/server"
import { getHTTPStatusCodeFromError } from "@trpc/server/http"
import { RATE_LIMIT_MESSAGE, TRPC_WINDOW, resetRateLimits } from "@/lib/rate-limit"
import { createContext } from "@/server/context"

/**
 * Гейт #186 (волна 5, план §4): потолок потока на `/api/trpc/*`.
 *
 * Проверяется не арифметика лимитера (она в `tests/unit/rate-limit.test.ts`),
 * а wiring: отказ обязан случаться **до** `auth.api.getSession`, иначе сам
 * лимитер становится нагрузкой на БД. Поэтому `next/headers` и `@/lib/auth`
 * подменены — счётчик вызовов getSession и есть доказательство порядка.
 */

const { getSession, clientIp } = vi.hoisted(() => ({
  getSession: vi.fn(async () => null),
  clientIp: { value: "203.0.113.1" },
}))

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": clientIp.value }),
}))

vi.mock("@/lib/auth", () => ({ auth: { api: { getSession } } }))

afterEach(() => vi.unstubAllEnvs())

beforeEach(() => {
  vi.stubEnv("TRUSTED_PROXY_IP_HEADER", "x-forwarded-for")
  resetRateLimits()
  getSession.mockClear()
  clientIp.value = "203.0.113.1"
})

describe("лимит потока на /api/trpc/* (#186)", () => {
  it("окно вычерпано → TOO_MANY_REQUESTS, и сессия не читается", async () => {
    for (let i = 0; i < TRPC_WINDOW.limit; i++) {
      await expect(createContext()).resolves.toMatchObject({ session: null })
    }
    expect(getSession).toHaveBeenCalledTimes(TRPC_WINDOW.limit)

    const err = await createContext().then(
      () => null,
      (e: unknown) => e as { code?: string; message?: string }
    )
    expect(err?.code).toBe("TOO_MANY_REQUESTS")
    expect(err?.message).toBe(RATE_LIMIT_MESSAGE)
    // Отказ дешевле чтения сессии: счётчик не сдвинулся ни на вызов.
    expect(getSession).toHaveBeenCalledTimes(TRPC_WINDOW.limit)
  })

  it("другой адрес не наследует исчерпанный бюджет", async () => {
    for (let i = 0; i < TRPC_WINDOW.limit; i++) await createContext()
    clientIp.value = "198.51.100.9"
    await expect(createContext()).resolves.toMatchObject({ session: null })
  })

  it("код существует в контракте tRPC и мапится в 429, а не в 500", () => {
    // Сообщение остаётся русским, форму ответа держит tRPC. Не было бы кода в
    // таблице — сервер отдал бы 500 вместо отказа, а клиент не понял бы причину.
    expect(getHTTPStatusCodeFromError(new TRPCError({ code: "TOO_MANY_REQUESTS" }))).toBe(429)
  })
})
