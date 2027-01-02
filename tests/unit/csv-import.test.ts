import { describe, expect, it } from "vitest"
import { buildCsv, companyCsvInput, contactCsvInput, importCsvRows, CsvInputError, EmptyCsvError } from "@/lib/csv"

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
    // Protected international phone cells round-trip through both typed imports.
    for (const [phone, expected] of [
      ["+1 202 555 0100", "+1 202 555 0100"],
      ["+7 (900) 000-00-00", "+7 (900) 000-00-00"],
      ["+442079460000", "+442079460000"],
      ["555", "555"],
      ["+A1", "'+A1"],
      ["=SUM(1,2)", "'=SUM(1,2)"],
      ["'+text", "'+text"],
    ] as const) {
      const companyRows: unknown[] = []
      const contactRows: unknown[] = []
      const companies = buildCsv([["Название", "Email", "Телефон", "Сайт"], ["Acme", "", phone, ""]])
      const contacts = buildCsv([["Имя", "Фамилия", "Email", "Телефон"], ["Mira", "", "", phone]])
      // The export must still protect spreadsheet cells beginning with + or =.
      if (/^[+=]/.test(phone)) {
        expect(companies).toContain(`"'${phone}"`)
        expect(contacts).toContain(`"'${phone}"`)
      }
      await importCsvRows(companies, async (row, columns) => { companyRows.push(companyCsvInput(row, columns).phone) })
      await importCsvRows(contacts, async (row, columns) => { contactRows.push(contactCsvInput(row, columns).phone) })
      expect(companyRows).toEqual([expected])
      expect(contactRows).toEqual([expected])
    }
    // Keep the header for entity-specific writable fields; extra spreadsheet
    // columns must not become an address/position just because they are fifth.
    for (const [header, cells, map, expected, expectedExtra] of [
      [
        ["Название", "Email", "Телефон", "Сайт", "Адрес"],
        ["Acme", "a@example.test", "555", "https://example.test", "Suite 3, Oak Road"],
        companyCsvInput, { name: "Acme", email: "a@example.test", phone: "555", website: "https://example.test" },
        { address: "Suite 3, Oak Road" },
      ],
      [
        ["Имя", "Фамилия", "Email", "Телефон", "Должность"],
        ["Mira", "June", "m@example.test", "555", "Shift lead"],
        contactCsvInput, { firstName: "Mira", lastName: "June", email: "m@example.test", phone: "555" },
        { position: "Shift lead" },
      ],
    ] as const) {
      for (const [labels, values, fields] of [
        [header, cells, { ...expected, ...expectedExtra }],
        [header.slice(0, 4), cells.slice(0, 4), expected],
        [[...header.slice(0, 4), "Other"], cells, expected],
        [[...header.slice(0, 4), "Other", header[4]], [...cells, "unrelated"], expected],
        [header, [...cells.slice(0, 4), ""], expected],
      ] as const) {
        const inputs: unknown[] = [];
        const result = await importCsvRows(buildCsv([[...labels], [...values]]), async (row, columns) => {
          inputs.push(map(row, columns))
        })
        expect(result).toEqual({ imported: 1, failed: 0 })
        expect(inputs).toEqual([fields])
      }
    }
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
