import { describe, expect, it } from "vitest"
import { importCsvRows, CsvInputError, EmptyCsvError } from "@/lib/csv"

describe("importCsvRows (логика импорта из ImportCsvButton)", () => {
  it("пропускает заголовок, считает импортированные и неудачные строки", async () => {
    const seen: string[][] = []
    const res = await importCsvRows(
      "Имя;Email;Phone;Website\nExample, Inc.;team@example.test;;\nМария;m@x.ru;;\nПётр;p@x.ru;;",
      async (cells) => {
        if (cells[0] === "Пётр") throw new Error("дубликат")
        seen.push(cells)
      }
    )
    expect(res).toEqual({ imported: 2, failed: 1 })
    expect(seen).toEqual([
      ["Example, Inc.", "team@example.test", "", ""],
      ["Мария", "m@x.ru", "", ""],
    ])
  })

  it("ошибка отдельной строки не прерывает импорт остальных", async () => {
    let calls = 0
    const res = await importCsvRows("a;b\n1;2\n3;4\n5;6", async () => {
      calls++
      throw new Error("всегда падаю")
    })
    expect(calls).toBe(3)
    expect(res).toEqual({ imported: 0, failed: 3 })
  })

  it("отклоняет пустой или незаконченный файл с понятным сообщением", async () => {
    await expect(importCsvRows("Имя;Email", async () => {})).rejects.toBeInstanceOf(
      EmptyCsvError
    )
    await expect(importCsvRows("", async () => {})).rejects.toThrow(/нет строк/)

    const seen: string[][] = []
    const collect = async (cells: string[]) => { seen.push(cells) }
    await expect(importCsvRows('Name;Email\nFirst;one@example.test\n"Lost\nSecond;two@example.test', collect))
      .rejects.toBeInstanceOf(CsvInputError)
    expect(seen).toEqual([])
    await expect(importCsvRows('Name;Email\n"Line one\nLine two";two@example.test', collect))
      .resolves.toEqual({ imported: 1, failed: 0 })
    expect(seen).toEqual([["Line one\nLine two", "two@example.test"]])
  })
})
