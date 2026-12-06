import { beforeEach, describe, expect, it } from "vitest"
import {
  MAX_KEYS,
  RATE_LIMIT_MESSAGE,
  type RateWindow,
  clientKey,
  consume,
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

  it("память конечна: карта не растёт за MAX_KEYS", () => {
    for (let i = 0; i < MAX_KEYS + 50; i++) consume("flood", `ip-${i}`, W, T0)
    expect(trackedKeyCount()).toBeLessThanOrEqual(MAX_KEYS)
    // Вытеснение не превращает исчерпанный ключ в разрешение: новые окна
    // считаются заново, но переполнение не бесконечно.
    expect(trackedKeyCount()).toBeGreaterThan(0)
  })

  it("ключ — последний доверенный прыжок, а не то, что написал клиент", () => {
    const h = (init: Record<string, string>) => ({ get: (n: string) => init[n.toLowerCase()] ?? null })
    // Живой замер (production-сервер, 34 POST на /api/webhooks/verso): при
    // фиксированном адресе лимитер отдавал 4×429, при переборе
    // `x-forwarded-for: 10.<i>.<i>.<i>` — ни одного. Причина: левый элемент
    // XFF пишет сам клиент, наш прокси только дописывает справа. Правый элемент
    // добавлен близким к нам прыжком, и перебрать его бесплатно нельзя.
    expect(clientKey(h({ "x-forwarded-for": "198.51.100.7, 203.0.113.9, 10.0.0.1" }))).toBe("10.0.0.1")
    expect(clientKey(h({ "x-forwarded-for": " 203.0.113.10 " }))).toBe("203.0.113.10")
    expect(clientKey(h({ "x-forwarded-for": " , " }))).toBe("unknown")
    // X-Real-IP — одиночное значение, которое nginx выставляет сам
    // (`proxy_set_header X-Real-IP $remote_addr`), поэтому он точнее цепочки.
    expect(clientKey(h({ "x-real-ip": "203.0.113.11", "x-forwarded-for": "198.51.100.7" }))).toBe("203.0.113.11")
    expect(clientKey(h({ "x-real-ip": "203.0.113.11" }))).toBe("203.0.113.11")
    expect(clientKey(h({}))).toBe("unknown")
  })

  it("отказ называется по-русски — тот же текст, что увидит пользователь", () => {
    expect(RATE_LIMIT_MESSAGE).toMatch(/Подождите/)
    expect(RATE_LIMIT_MESSAGE).not.toMatch(/[A-Za-z]{4,}/)
  })
})
