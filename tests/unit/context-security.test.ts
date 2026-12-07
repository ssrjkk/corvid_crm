import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  MAX_KEYS, RATE_LIMIT_MESSAGE, TRPC_GLOBAL_WINDOW, TRPC_WINDOW,
  consume, resetRateLimits,
} from "@/lib/rate-limit"
import { createContext } from "@/server/context"
import { GET, POST } from "@/app/api/trpc/[trpc]/route"

const { getSession, findUnique, nextHeaders, procedureCall } = vi.hoisted(() => ({
  getSession: vi.fn(async (): Promise<{ user: { id: string } } | null> => null),
  findUnique: vi.fn(async () => ({ role: "VIEWER" })),
  nextHeaders: vi.fn(async () => new Headers()),
  procedureCall: vi.fn(() => "ok"),
}))
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession } } }))
vi.mock("@/lib/prisma", () => ({ prisma: { user: { findUnique } } }))
vi.mock("next/headers", () => ({ headers: nextHeaders }))
vi.mock("@/server/routers/_app", async () => {
  // Настоящие tRPC v11 adapter, transformer и errorFormatter; только процедуры
  // заменены локальными spy. Ни сервера, ни HTTP-сети, ни базы в этих тестах нет.
  const { router, anonymousProcedure } = await import("@/server/trpc")
  return {
    appRouter: router({
      ping: anonymousProcedure.query(() => procedureCall()),
      write: anonymousProcedure.mutation(() => procedureCall()),
    }),
  }
})

const T0 = 1_700_000_000_000

beforeEach(() => {
  resetRateLimits()
  vi.clearAllMocks()
  getSession.mockResolvedValue(null)
  vi.stubEnv("TRUSTED_PROXY_IP_HEADER", undefined)
  vi.spyOn(Date, "now").mockReturnValue(T0)
})

afterEach(() => {
  resetRateLimits()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function request(paths = ["ping"], method: "GET" | "POST" = "GET", headers: HeadersInit = {}) {
  const batch = paths.length > 1
  const hdrs = new Headers(headers)
  if (method === "POST") hdrs.set("content-type", "application/json")
  const req = new Request(`http://localhost:3000/api/trpc/${paths.join(",")}${batch ? "?batch=1" : ""}`, {
    method,
    headers: hdrs,
    ...(method === "POST" ? { body: "{}" } : {}),
  })
  return method === "POST" ? POST(req) : GET(req)
}

async function expectLimited(response: Response, count = 1) {
  expect(response.status).toBe(429)
  const body = await response.json()
  const results = Array.isArray(body) ? body : [body]
  expect(results).toHaveLength(count)
  for (const result of results) {
    expect(result).toMatchObject({
      error: {
        json: {
          message: RATE_LIMIT_MESSAGE,
          code: expect.any(Number),
          data: { code: "TOO_MANY_REQUESTS", httpStatus: 429 },
        },
      },
    })
  }
}

describe("tRPC context: бюджет до сессии и реальный batch metadata", () => {
  it("вызов без HTTP options сохраняет next/headers и стоимость не меньше 1", async () => {
    consume("trpc", "unknown", TRPC_WINDOW, T0, TRPC_WINDOW.limit - 1)
    await expect(createContext()).resolves.toMatchObject({ session: null, user: null })
    await expect(createContext()).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS", message: RATE_LIMIT_MESSAGE })
    expect(nextHeaders).toHaveBeenCalledTimes(2)
    expect(getSession).toHaveBeenCalledTimes(1)
    expect(findUnique).not.toHaveBeenCalled()
  })

  it("без opt-in оба поддельных IP-заголовка остаются в общем unknown окне", async () => {
    consume("trpc", "unknown", TRPC_WINDOW, T0, TRPC_WINDOW.limit)
    for (const ip of ["203.0.113.7", "198.51.100.8"]) {
      await expectLimited(await request(["ping"], "GET", { "x-real-ip": ip, "x-forwarded-for": ip }))
    }
    expect(getSession).not.toHaveBeenCalled()
    expect(findUnique).not.toHaveBeenCalled()
    expect(procedureCall).not.toHaveBeenCalled()
    expect(nextHeaders).not.toHaveBeenCalled()
  })

  it.each(["x-real-ip", "x-forwarded-for"])("%s с явным opt-in даёт независимые клиентские окна", async (header) => {
    vi.stubEnv("TRUSTED_PROXY_IP_HEADER", header)
    consume("trpc", "203.0.113.7", TRPC_WINDOW, T0, TRPC_WINDOW.limit)
    await expectLimited(await request(["ping"], "GET", { [header]: "203.0.113.7" }))
    expect(getSession).not.toHaveBeenCalled()
    const response = await request(["ping"], "GET", { [header]: "198.51.100.8" })
    expect(response.status).toBe(200)
    expect(getSession).toHaveBeenCalledTimes(1)
    expect(getSession.mock.calls[0]).toEqual([{ headers: expect.any(Headers) }])
    expect(nextHeaders).not.toHaveBeenCalled()
  })

  it("глобальный потолок переживает churn и отказывает новому адресу до getSession", async () => {
    vi.stubEnv("TRUSTED_PROXY_IP_HEADER", "x-forwarded-for")
    consume("trpc:global", "*", TRPC_GLOBAL_WINDOW, T0, TRPC_GLOBAL_WINDOW.limit)
    for (let i = 0; i < MAX_KEYS + 1; i++) consume("noise", `ip-${i}`, TRPC_WINDOW, T0)
    await expectLimited(await request(["ping"], "GET", { "x-forwarded-for": "203.0.113.90" }))
    expect(getSession).not.toHaveBeenCalled()
    expect(findUnique).not.toHaveBeenCalled()
    expect(procedureCall).not.toHaveBeenCalled()

    vi.mocked(Date.now).mockReturnValue(T0 + TRPC_GLOBAL_WINDOW.windowMs)
    expect((await request()).status).toBe(200)
    expect(getSession).toHaveBeenCalledTimes(1)
  })

  it.each(["GET", "POST"] as const)("%s: обычный batch работает и списывает каждую процедуру с per-key окна", async (method) => {
    vi.stubEnv("TRUSTED_PROXY_IP_HEADER", "x-real-ip")
    const paths = Array<string>(3).fill(method === "GET" ? "ping" : "write")
    consume("trpc", "203.0.113.7", TRPC_WINDOW, T0, TRPC_WINDOW.limit - paths.length)
    const response = await request(paths, method, { "x-real-ip": "203.0.113.7" })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(paths.map(() => ({ result: { data: { json: "ok" } } })))
    expect(getSession).toHaveBeenCalledTimes(1)
    expect(procedureCall).toHaveBeenCalledTimes(paths.length)
    await expectLimited(await request([paths[0]], method, { "x-real-ip": "203.0.113.7" }))
    expect(getSession).toHaveBeenCalledTimes(1)
    expect(procedureCall).toHaveBeenCalledTimes(paths.length)
    expect((await request([paths[0]], method, { "x-real-ip": "198.51.100.8" })).status).toBe(200)
  })

  it.each(["GET", "POST"] as const)("%s: batch списывает глобальную стоимость, не только один HTTP-запрос", async (method) => {
    vi.stubEnv("TRUSTED_PROXY_IP_HEADER", "x-forwarded-for")
    consume("trpc:global", "*", TRPC_GLOBAL_WINDOW, T0, TRPC_GLOBAL_WINDOW.limit - 3)
    const path = method === "GET" ? "ping" : "write"
    expect((await request([path, path, path], method, { "x-forwarded-for": "203.0.113.7" })).status).toBe(200)
    await expectLimited(await request([path], method, { "x-forwarded-for": "198.51.100.8" }))
    expect(getSession).toHaveBeenCalledTimes(1)
    expect(procedureCall).toHaveBeenCalledTimes(3)
  })

  it.each(["trpc", "trpc:global"])("batch сверх остатка %s отклоняется целиком до сессии", async (scope) => {
    const window = scope === "trpc" ? TRPC_WINDOW : TRPC_GLOBAL_WINDOW
    consume(scope, scope === "trpc" ? "unknown" : "*", window, T0, window.limit - 2)
    await expectLimited(await request(["ping", "ping", "ping"]), 3)
    expect(getSession).not.toHaveBeenCalled()
    expect(findUnique).not.toHaveBeenCalled()
    expect(procedureCall).not.toHaveBeenCalled()
  })

  it("отказы per-key тоже расходуют глобальный бюджет", async () => {
    vi.stubEnv("TRUSTED_PROXY_IP_HEADER", "x-real-ip")
    consume("trpc", "203.0.113.7", TRPC_WINDOW, T0, TRPC_WINDOW.limit)
    consume("trpc:global", "*", TRPC_GLOBAL_WINDOW, T0, TRPC_GLOBAL_WINDOW.limit - 2)
    await expectLimited(await request(["ping"], "GET", { "x-real-ip": "203.0.113.7" }))
    await expectLimited(await request(["ping"], "GET", { "x-real-ip": "203.0.113.7" }))
    await expectLimited(await request(["ping"], "GET", { "x-real-ip": "198.51.100.8" }))
    expect(getSession).not.toHaveBeenCalled()
  })

  it("параллельные контексты не получают одну оставшуюся глобальную единицу дважды", async () => {
    vi.stubEnv("TRUSTED_PROXY_IP_HEADER", "x-real-ip")
    consume("trpc:global", "*", TRPC_GLOBAL_WINDOW, T0, TRPC_GLOBAL_WINDOW.limit - 1)
    const responses = await Promise.all([
      request(["ping"], "GET", { "x-real-ip": "203.0.113.7" }),
      request(["ping"], "GET", { "x-real-ip": "198.51.100.8" }),
    ])
    expect(responses.map((response) => response.status).sort()).toEqual([200, 429])
    expect(getSession).toHaveBeenCalledTimes(1)
    expect(procedureCall).toHaveBeenCalledTimes(1)
  })
})
