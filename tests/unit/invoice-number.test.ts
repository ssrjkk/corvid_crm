import { describe, expect, it, vi } from "vitest"
import {
  createInvoiceWithNumber,
  formatInvoiceNumber,
  isUniqueViolation,
  parseInvoiceSequence,
} from "@/server/invoice-number"

/**
 * V26/V39 «Целостность»: номер счёта — максимальный суффикс + 1, а не count.
 * После удаления счёта count выдавал занятый номер; теперь это невозможно.
 * При двух одновременных create оба читают одинаковый максимум → P2002,
 * ретрай пересчитывает номер (SQLite сериализует запись). Здесь проверяется
 * чистая логика с инъекцией зависимостей — реальную гонку не воспроизвести.
 */
describe("formatInvoiceNumber", () => {
  it("паддинг до 4 знаков", () => {
    expect(formatInvoiceNumber(1)).toBe("INV-0001")
    expect(formatInvoiceNumber(10)).toBe("INV-0010")
    expect(formatInvoiceNumber(124)).toBe("INV-0124")
    expect(formatInvoiceNumber(10000)).toBe("INV-10000")
  })
})

describe("parseInvoiceSequence", () => {
  it("разбирает стандартный номер", () => {
    expect(parseInvoiceSequence("INV-0001")).toBe(1)
    expect(parseInvoiceSequence("INV-0042")).toBe(42)
    expect(parseInvoiceSequence(" INV-10000 ")).toBe(10000)
  })

  it("нестандартные номера не участвуют в максимуме", () => {
    expect(parseInvoiceSequence("42")).toBe(0)
    expect(parseInvoiceSequence("INV-")).toBe(0)
    expect(parseInvoiceSequence("INV-abc")).toBe(0)
    expect(parseInvoiceSequence("СЧЁТ-0007")).toBe(0)
  })
})

describe("isUniqueViolation", () => {
  it("распознаёт P2002 duck-typing'ом", () => {
    expect(isUniqueViolation({ code: "P2002" })).toBe(true)
    expect(isUniqueViolation({ code: "P2025" })).toBe(false)
    expect(isUniqueViolation(new Error("plain"))).toBe(false)
    expect(isUniqueViolation(null)).toBe(false)
    expect(isUniqueViolation("P2002")).toBe(false)
  })
})

describe("createInvoiceWithNumber", () => {
  const uniqueError = Object.assign(new Error("Unique constraint failed"), { code: "P2002" })

  it("восстанавливается после гонки: ретрай пересчитывает номер", async () => {
    const numbers = ["INV-0001", "INV-0002"] // первая попытка конфликтует
    const nextNumber = vi.fn(async () => numbers.shift() ?? "INV-0003")
    const create = vi
      .fn<(number: string) => Promise<string>>()
      .mockRejectedValueOnce(uniqueError)
      .mockResolvedValueOnce("ok")

    const result = await createInvoiceWithNumber(3, nextNumber, create)

    expect(result).toBe("ok")
    expect(nextNumber).toHaveBeenCalledTimes(2)
    expect(create.mock.calls.map(([n]) => n)).toEqual(["INV-0001", "INV-0002"])
  })

  it("исчерпание попыток бросает последнюю ошибку", async () => {
    const nextNumber = vi.fn(async () => "INV-0001")
    const create = vi.fn(async () => {
      throw uniqueError
    })

    await expect(createInvoiceWithNumber(3, nextNumber, create)).rejects.toThrow(
      "Unique constraint failed"
    )
    expect(nextNumber).toHaveBeenCalledTimes(3)
    expect(create).toHaveBeenCalledTimes(3)
  })

  it("не-уникальная ошибка пробрасывается сразу, без ретраев", async () => {
    const boom = new Error("connection lost")
    const nextNumber = vi.fn(async () => "INV-0001")
    const create = vi.fn(async () => {
      throw boom
    })

    await expect(createInvoiceWithNumber(3, nextNumber, create)).rejects.toBe(boom)
    expect(nextNumber).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledTimes(1)
  })
})
