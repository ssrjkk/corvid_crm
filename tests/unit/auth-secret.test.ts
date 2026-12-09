import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Проверяем fail-closed конфигурацию, не открывая БД и не создавая сессии.
const { betterAuthMock } = vi.hoisted(() => ({
  betterAuthMock: vi.fn((options: { secret: string; baseURL: string; trustedOrigins: string[] }) => ({ options })),
}))
vi.mock("better-auth", () => ({ betterAuth: betterAuthMock }))
vi.mock("better-auth/adapters/prisma", () => ({ prismaAdapter: vi.fn(() => ({})) }))
vi.mock("@/lib/prisma", () => ({ prisma: {} }))

const VALID_SECRET = "0123456789abcdef0123456789abcdef"

beforeEach(() => {
  vi.resetModules()
  betterAuthMock.mockClear()
  vi.stubEnv("NODE_ENV", "test")
  vi.stubEnv("BETTER_AUTH_SECRET", VALID_SECRET)
  vi.stubEnv("BETTER_AUTH_URL", undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

async function configuredOptions() {
  await import("@/lib/auth")
  expect(betterAuthMock).toHaveBeenCalledTimes(1)
  return betterAuthMock.mock.calls[0][0]
}

describe("auth secret (fail-closed)", () => {
  it.each(["production", "development", "test"])("%s: секрет обязателен, минимум 32 символа без whitespace", async (environment) => {
    vi.stubEnv("NODE_ENV", environment)
    vi.stubEnv("BETTER_AUTH_URL", "https://crm.example.test")
    for (const secret of [undefined, "", "a".repeat(31), " ".repeat(32), `${"a".repeat(31)} `, ` ${VALID_SECRET}`, `${VALID_SECRET}\n`, `${VALID_SECRET}\tmore`, `${VALID_SECRET}\u00a0`]) {
      vi.stubEnv("BETTER_AUTH_SECRET", secret)
      vi.resetModules()
      await expect(import("@/lib/auth")).rejects.toThrow(/BETTER_AUTH_SECRET/)
      expect(betterAuthMock).not.toHaveBeenCalled()
    }
  })

  it.each([32, 64])("принимает секрет длиной %i без изменения его значения", async (length) => {
    const secret = "a".repeat(length)
    vi.stubEnv("BETTER_AUTH_SECRET", secret)
    expect((await configuredOptions()).secret).toBe(secret)
  })
})

describe("auth URL и фиксированный origin", () => {
  it.each([undefined, "", "   "])("production требует явно заданный URL: %s", async (url) => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("BETTER_AUTH_URL", url)
    await expect(import("@/lib/auth")).rejects.toThrow(/BETTER_AUTH_URL/)
    expect(betterAuthMock).not.toHaveBeenCalled()
  })

  it.each([
    "not-a-url", "/api/auth", "//crm.example.test", "https:crm.example.test",
    "ftp://crm.example.test", "javascript:alert(1)", "https://",
    "https://user:password@crm.example.test", "https://crm.example.test?next=evil",
    "https://crm.example.test#fragment", " https://crm.example.test ",
    "https://crm.example.test\\evil", "https://crm.example.test:99999",
  ])("отклоняет некорректный/неоднозначный URL: %s", async (url) => {
    vi.stubEnv("BETTER_AUTH_URL", url)
    await expect(import("@/lib/auth")).rejects.toThrow(/BETTER_AUTH_URL/)
    expect(betterAuthMock).not.toHaveBeenCalled()
  })

  it.each([
    "http://crm.example.test", "http://192.168.1.10:3000", "http://0.0.0.0:3000",
    "http://localhost.evil.test", "http://127.0.0.1.evil.test", "http://[::2]:3000",
  ])("production не разрешает HTTP за пределами loopback: %s", async (url) => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("BETTER_AUTH_URL", url)
    await expect(import("@/lib/auth")).rejects.toThrow(/HTTPS/)
    expect(betterAuthMock).not.toHaveBeenCalled()
  })

  it.each([
    "https://crm.example.test", "https://crm.example.test:8443/api/auth",
    "http://localhost:3000", "http://127.0.0.1:3000", "http://127.1.2.3:3000", "http://[::1]:3000",
  ])("production принимает HTTPS или явный HTTP loopback: %s", async (url) => {
    vi.stubEnv("NODE_ENV", "production")
    vi.stubEnv("BETTER_AUTH_URL", url)
    const options = await configuredOptions()
    expect(options.baseURL).toBe(new URL(url).href)
    // Именно массив: callback, отражающий Host/x-forwarded-proto, недопустим.
    expect(options.trustedOrigins).toEqual([new URL(url).origin])
  })

  it.each(["development", "test"])("%s сохраняет только локальный default origin", async (environment) => {
    vi.stubEnv("NODE_ENV", environment)
    const options = await configuredOptions()
    expect(options.baseURL).toBe("http://localhost:3000/")
    expect(options.trustedOrigins).toEqual(["http://localhost:3000"])
  })

  it("явный dev URL заменяет localhost, а не расширяет trustedOrigins", async () => {
    vi.stubEnv("NODE_ENV", "development")
    vi.stubEnv("BETTER_AUTH_URL", "http://dev.example.test:3000/api/auth")
    expect((await configuredOptions()).trustedOrigins).toEqual(["http://dev.example.test:3000"])
  })
})
