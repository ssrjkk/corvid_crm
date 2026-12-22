import { describe, expect, it, vi } from "vitest"

/**
 * Контракт health-пробы: 200 только когда база отвечает, 503 иначе.
 * prisma замокан намеренно — тест проверяет решение роута, а живая база
 * в остальных тестах уже доказана; здесь важно, что отказ БД не выглядит
 * как «всё хорошо».
 */
const query = vi.fn()
vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: (...args: unknown[]) => query(...args) } }))
// connection() вне запроса Next бросает; в тесте он не нужен, а NextResponse — нужен.
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>()
  return { ...actual, connection: vi.fn() }
})

const { GET } = await import("@/app/api/health/route")

describe("GET /api/health", () => {
  it("база отвечает — 200 и db up", async () => {
    query.mockResolvedValueOnce([{ 1: 1 }])
    const response = await GET()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, db: "up" })
  })

  it("база недоступна — 503 и db down, без текста ошибки наружу", async () => {
    query.mockRejectedValueOnce(new Error("connection refused: /secret/path"))
    const response = await GET()
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ ok: false, db: "down" })
  })
})
