import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  MAX_KEYS,
  RATE_LIMIT_MESSAGE,
  type RateWindow,
  clientKey,
  consume,
  resetKey,
  resetRateLimits,
  trackedKeyCount,
} from "@/lib/rate-limit"

/**
 * Гейт #186 (волна 5, план §4): арифметика фиксированного окна. Роут-тесты
 * (`tests/server/verso-webhook.test.ts`) доказывают, что лимитер стоит в пути
 * запроса; этот файл доказывает, что сама механика считает окно, а не что-то
 * похожее на него: граница, перекат, независимость ключей и конечность памяти.
 */

const W: RateWindow = { limit: 3, windowMs: 10_000 }
const T0 = 1_700_000_000_000

beforeEach(() => {
  resetRateLimits()
  vi.stubEnv("TRUSTED_PROXY_IP_HEADER", undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("фиксированное окно (#186)", () => {
  it("пусто, лимит, перелом", () => {
    expect(consume("s", "a", W, T0)).toMatchObject({ allowed: true, remaining: 2 })
    expect(consume("s", "a", W, T0 + 1).allowed).toBe(true)
    expect(consume("s", "a", W, T0 + 2).allowed).toBe(true)
    const over = consume("s", "a", W, T0 + 3)
    expect(over.allowed).toBe(false)
    expect(over.remaining).toBe(0)
    // Окно ещё не истекло: отказ обязан называть остаток, иначе клиент не может
    // перезапросить правильно.
    expect(over.retryAfterMs).toBeGreaterThan(0)
    expect(over.retryAfterMs).toBeLessThanOrEqual(W.windowMs)
  })

  it("окно перекатывается, счётчик обнуляется", () => {
    for (let i = 0; i < W.limit; i++) consume("s", "a", W, T0)
    expect(consume("s", "a", W, T0 + W.windowMs - 1).allowed).toBe(false)
    expect(consume("s", "a", W, T0 + W.windowMs)).toMatchObject({ allowed: true, remaining: 2 })
  })

  it("ключи и области независимы", () => {
    for (let i = 0; i < W.limit; i++) consume("webhook-verso", "1.1.1.1", W, T0)
    expect(consume("webhook-verso", "1.1.1.1", W, T0).allowed).toBe(false)
    expect(consume("webhook-verso", "2.2.2.2", W, T0).allowed).toBe(true)
    expect(consume("trpc", "1.1.1.1", W, T0).allowed).toBe(true)
  })

  it("resetKey освобождает только своё окно", () => {
    for (let i = 0; i < W.limit; i++) consume("password-change", "user-1", W, T0)
    consume("password-change", "user-2", W, T0)
    expect(consume("password-change", "user-1", W, T0).allowed).toBe(false)

    resetKey("password-change", "user-1")

    // Своё окно обнулено, чужое и другие области не задеты.
    expect(consume("password-change", "user-1", W, T0)).toMatchObject({ allowed: true, remaining: 2 })
    expect(consume("password-change", "user-2", W, T0).allowed).toBe(true)
  })

  it("память конечна: карта не растёт за MAX_KEYS", () => {
    for (let i = 0; i < MAX_KEYS + 50; i++) consume("flood", `ip-${i}`, W, T0)
    expect(trackedKeyCount()).toBeLessThanOrEqual(MAX_KEYS)
    // Per-key окна могут вытесняться; глобальные окна проверяются отдельно.
    expect(trackedKeyCount()).toBeGreaterThan(0)
  })

  it("стоимость batch списывается целиком и не сдвигает границу окна", () => {
    expect(consume("trpc", "a", W, T0, 2)).toMatchObject({ allowed: true, remaining: 1 })
    expect(consume("trpc", "a", W, T0 + 1, 2)).toEqual({
      allowed: false, remaining: 0, retryAfterMs: W.windowMs - 1,
    })
    expect(consume("trpc", "a", W, T0 + W.windowMs, 3)).toMatchObject({ allowed: true, remaining: 0 })
  })

  it("первый oversized batch не получает бесплатный проход", () => {
    expect(consume("trpc", "new", W, T0, W.limit + 1)).toEqual({
      allowed: false, remaining: 0, retryAfterMs: W.windowMs,
    })
    expect(consume("trpc", "new", W, T0 + 1).allowed).toBe(false)
  })

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("некорректная стоимость %s не ослабляет окно", (cost) => {
    expect(() => consume("trpc", "a", W, T0, cost)).toThrow(RangeError)
    expect(trackedKeyCount()).toBe(0)
  })

  it.each(["trpc:global", "webhook-verso:global"])("%s нельзя вытеснить churn других ключей", (scope) => {
    expect(consume(scope, "*", W, T0, W.limit).allowed).toBe(true)
    for (let i = 0; i < MAX_KEYS + 50; i++) {
      consume("trpc", `ip-${i}`, W, T0 + 1)
      consume(scope, `not-global-${i}`, W, T0 + 1)
    }
    expect(trackedKeyCount()).toBeLessThanOrEqual(MAX_KEYS)
    expect(consume(scope, "*", W, T0 + 2)).toEqual({
      allowed: false, remaining: 0, retryAfterMs: W.windowMs - 2,
    })
    expect(consume(scope, "*", W, T0 + W.windowMs).allowed).toBe(true)
  })

  it("глобальные окна независимы друг от друга и сбрасываются для тестов", () => {
    consume("trpc:global", "*", W, T0, W.limit)
    expect(consume("trpc:global", "*", W, T0).allowed).toBe(false)
    expect(consume("webhook-verso:global", "*", W, T0).allowed).toBe(true)
    expect(trackedKeyCount()).toBe(0)
    resetRateLimits()
    expect(consume("trpc:global", "*", W, T0).allowed).toBe(true)
  })

  it("отказ называется по-русски — тот же текст, что увидит пользователь", () => {
    expect(RATE_LIMIT_MESSAGE).toMatch(/Подождите/)
    expect(RATE_LIMIT_MESSAGE).not.toMatch(/[A-Za-z]{4,}/)
  })
})

describe("доверие к заголовкам адреса только через opt-in", () => {
  it("по умолчанию вообще не читает IP-заголовки", () => {
    const get = vi.fn(() => "203.0.113.7")
    expect(clientKey({ get })).toBe("unknown")
    expect(get).not.toHaveBeenCalled()
  })

  it("перебор обоих заголовков без настройки не меняет бюджет", () => {
    for (let i = 0; i < W.limit + 2; i++) {
      const key = clientKey(new Headers({ "x-real-ip": `203.0.113.${i}`, "x-forwarded-for": `198.51.100.${i}` }))
      expect(key).toBe("unknown")
      expect(consume("s", key, W, T0).allowed).toBe(i < W.limit)
    }
    expect(trackedKeyCount()).toBe(1)
  })

  it("явно доверенный XFF: последний непустой IP, не клиентский первый", () => {
    vi.stubEnv("TRUSTED_PROXY_IP_HEADER", "x-forwarded-for")
    expect(clientKey(new Headers({ "x-forwarded-for": "198.51.100.7, 203.0.113.9, 10.0.0.1" }))).toBe("10.0.0.1")
    expect(clientKey(new Headers({ "x-forwarded-for": " 203.0.113.10, " }))).toBe("203.0.113.10")
    expect(clientKey(new Headers({ "x-real-ip": "203.0.113.11", "x-forwarded-for": "198.51.100.7" }))).toBe("198.51.100.7")
    expect(clientKey(new Headers({ "x-real-ip": "203.0.113.11" }))).toBe("unknown")
  })

  it("явно доверенный X-Real-IP: одиночный IP, без fallback на XFF", () => {
    vi.stubEnv("TRUSTED_PROXY_IP_HEADER", "x-real-ip")
    expect(clientKey(new Headers({ "x-real-ip": " 203.0.113.11 ", "x-forwarded-for": "198.51.100.7" }))).toBe("203.0.113.11")
    expect(clientKey(new Headers({ "x-real-ip": "2001:db8::1" }))).toBe("2001:db8::1")
    expect(clientKey(new Headers({ "x-real-ip": "203.0.113.11, 198.51.100.7" }))).toBe("unknown")
    expect(clientKey(new Headers({ "x-forwarded-for": "198.51.100.7" }))).toBe("unknown")
  })

  it.each(["x-real-ip", "x-forwarded-for"])("%s: пустой или некорректный IP не становится новым ключом", (header) => {
    vi.stubEnv("TRUSTED_PROXY_IP_HEADER", header)
    for (const value of ["", " , ", "arbitrary-client-id", "999.999.999.999", "203.0.113.1:4000"]) {
      expect(clientKey(new Headers({ [header]: value }))).toBe("unknown")
    }
    expect(clientKey(new Headers())).toBe("unknown")
  })

  it.each(["forwarded", "host", "X-Real-IP", "x-real-ip,x-forwarded-for", " "])("отклоняет неподдерживаемую настройку %s", (header) => {
    vi.stubEnv("TRUSTED_PROXY_IP_HEADER", header)
    expect(() => clientKey(new Headers())).toThrow(/TRUSTED_PROXY_IP_HEADER/)
  })

  it("пустая настройка тоже не даёт доверия", () => {
    vi.stubEnv("TRUSTED_PROXY_IP_HEADER", "")
    expect(clientKey(new Headers({ "x-real-ip": "203.0.113.1" }))).toBe("unknown")
  })
})
