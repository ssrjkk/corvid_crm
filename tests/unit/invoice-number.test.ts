import { describe, expect, it } from "vitest"
import {
  formatInvoiceNumber,
  isUniqueViolation,
  parseInvoiceSequence,
} from "@/server/invoice-number"

/**
 * Формат и разбор номера. Постоянство счётчика, запрет повторной выдачи
 * удалённого номера и восемь параллельных create проверяются на реальном
 * роутере в tests/server/invoices.test.ts.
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
    expect(parseInvoiceSequence("INV-10000")).toBe(10000)
  })

  it("нестандартные номера не участвуют в максимуме", () => {
    expect(parseInvoiceSequence("42")).toBe(0)
    expect(parseInvoiceSequence("INV-")).toBe(0)
    expect(parseInvoiceSequence("INV-abc")).toBe(0)
    expect(parseInvoiceSequence("СЧЁТ-0007")).toBe(0)
    // Пробел по краям — не номер: тот же отказ держит SQL-предикат
    // `SUBSTR(number,1,4) = 'INV-'` и `NOT GLOB '*[^0-9]*'`.
    expect(parseInvoiceSequence(" INV-10000 ")).toBe(0)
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
