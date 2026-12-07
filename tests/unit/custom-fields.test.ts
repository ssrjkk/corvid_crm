import { describe, expect, it } from "vitest"
import { normalizeFieldValue } from "@/server/custom-fields"
import { customEntityTypeLabels, customFieldTypeLabels, fieldOptions, formatCustomValue } from "@/lib/custom-fields"
import type { CustomFieldDef } from "@/server/custom-fields"

/** V32 «Универсальность»: типизированные значения кастомных полей. */

const text: CustomFieldDef = { type: "TEXT", options: null }
const number: CustomFieldDef = { type: "NUMBER", options: null }
const date: CustomFieldDef = { type: "DATE", options: null }
const select: CustomFieldDef = { type: "SELECT", options: ["Квартира", "Дом", "Участок"] }

describe("normalizeFieldValue", () => {
  it("пустое значение → пустая строка (поле не заполнено)", () => {
    expect(normalizeFieldValue(text, "")).toBe("")
    expect(normalizeFieldValue(number, "   ")).toBe("")
  })

  it("TEXT обрезает пробелы", () => {
    expect(normalizeFieldValue(text, "  кирпич  ")).toBe("кирпич")
  })

  it("NUMBER: запятая — валидный разделитель, хранится канонично", () => {
    expect(normalizeFieldValue(number, "64,5")).toBe("64.5")
    expect(normalizeFieldValue(number, "1 200")).toBe("1200")
    expect(normalizeFieldValue(number, "-3")).toBe("-3")
  })

  it("NUMBER: мусор и бесконечность отклоняются по-русски", () => {
    expect(() => normalizeFieldValue(number, "abc")).toThrow(/Введите число/)
    expect(() => normalizeFieldValue(number, "1e13")).toThrow(/Слишком большое число/)
    expect(() => normalizeFieldValue(number, "1,0e999")).toThrow()
  })

  it("DATE: только существующий календарный день без времени", () => {
    for (const value of ["2026-11-17", "2024-02-29", "2026-12-31"]) {
      expect(normalizeFieldValue(date, value)).toBe(value)
    }
    for (const value of ["завчера", "2026-02-31", "2025-02-29", "2026-13-01", "2026-11-17T00:00:00Z"]) {
      expect(() => normalizeFieldValue(date, value), value).toThrow(/Некорректная дата/)
    }
  })

  it("SELECT: только точный вариант из списка", () => {
    expect(normalizeFieldValue(select, "Дом")).toBe("Дом")
    expect(normalizeFieldValue(select, " Дом ")).toBe("Дом")
    expect(() => normalizeFieldValue(select, "гараж")).toThrow(/вариант из списка/)
  })

  it("SELECT без вариантов не пропускает ничего", () => {
    expect(() => normalizeFieldValue({ type: "SELECT", options: null }, "Дом")).toThrow(
      /вариант из списка/
    )
  })
})

describe("fieldOptions (безопасное чтение Json)", () => {
  it("массив строк остаётся, мусор отфильтровывается", () => {
    expect(fieldOptions(["a", 1, null, "b"])).toEqual(["a", "b"])
    expect(fieldOptions("not-array")).toEqual([])
    expect(fieldOptions(null)).toEqual([])
  })
})

describe("customFieldTypeLabels", () => {
  it("все четыре типа подписаны по-русски", () => {
    expect(customFieldTypeLabels.TEXT).toBe("Текст")
    expect(customFieldTypeLabels.NUMBER).toBe("Число")
    expect(customFieldTypeLabels.DATE).toBe("Дата")
    expect(customFieldTypeLabels.SELECT).toBe("Список")
  })
})

describe("customEntityTypeLabels (V33)", () => {
  it("все три сущности подписаны по-русски", () => {
    expect(customEntityTypeLabels.DEAL).toBe("Сделки")
    expect(customEntityTypeLabels.COMPANY).toBe("Компании")
    expect(customEntityTypeLabels.CONTACT).toBe("Контакты")
  })
})

describe("formatCustomValue (детальные карточки)", () => {
  it("NUMBER — ru-формат с запятой", () => {
    expect(formatCustomValue("NUMBER", "64.5")).toBe("64,5")
    expect(formatCustomValue("NUMBER", "1200")).toBe("1\u00A0200")
  })

  it("DATE не меняет календарный день между часовыми поясами", () => {
    const previous = process.env.TZ
    try {
      for (const zone of ["UTC", "Europe/Moscow", "America/Los_Angeles"]) {
        process.env.TZ = zone
        expect(formatCustomValue("DATE", "2026-11-17"), zone).toBe("17.11.2026")
        expect(formatCustomValue("DATE", "2024-02-29"), zone).toBe("29.02.2024")
        expect(formatCustomValue("DATE", "мусор")).toBe("—")
      }
    } finally {
      if (previous === undefined) delete process.env.TZ
      else process.env.TZ = previous
    }
  })

  it("TEXT и SELECT — как введено", () => {
    expect(formatCustomValue("TEXT", "кирпич")).toBe("кирпич")
    expect(formatCustomValue("SELECT", "Дом")).toBe("Дом")
  })
})
