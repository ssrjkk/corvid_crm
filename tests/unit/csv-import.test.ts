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
  it.each([";", ","] as const)("отклоняет посторонние кавычки в строке (%s) до любых мутаций", async (delimiter) => {
    const malformed = [
      'Acme "North"',
      'Acme""North',
      '"Acme"tail',
      '"Acme" "North"',
      '""tail',
      '"Acme ""North"""tail',
      '"Acme"\t tail',
    ]
    for (const cell of malformed) {
      // A valid row before the bad row must not be sent to a mutation callback.
      const source = `Name${delimiter}Email\nFirst${delimiter}one@example.test\r${cell}${delimiter}two@example.test\r\nLast${delimiter}last@example.test`
      const seen: string[][] = []
      const action = importCsvRows(source, async (row) => { seen.push(row) })
      await expect(action, cell).rejects.toBeInstanceOf(CsvInputError)
      await expect(action, cell).rejects.toThrow(/кавычки/i)
      expect(seen, cell).toEqual([])
    }
  })

  it("отклоняет некорректные кавычки в заголовке, не меняя строки данных", async () => {
    for (const delimiter of [";", ","]) {
      for (const malformedHeader of ['Name "alias"', '"Name"tail', '"Name" "alias"']) {
        const seen: string[][] = []
        const source = `\uFEFF\r\n${malformedHeader}${delimiter}Email\r\nAcme${delimiter}team@example.test`
        await expect(importCsvRows(source, async (row) => { seen.push(row) })).rejects.toBeInstanceOf(CsvInputError)
        expect(seen).toEqual([])
      }
    }
  })

  it.each([";", ","] as const)("сохраняет пробельные отступы, двойные кавычки и переводы строк (%s)", async (delimiter) => {
    const otherDelimiter = delimiter === ";" ? "," : ";"
    const pad = " \t\u00a0"
    const name = `Alpha "North";,\r\nBeta\rGamma`
    const quoted = `${pad}"${name.replace(/"/g, '""')}"${pad}`
    for (const terminator of ["\r", "\n", "\r\n"]) {
      const header = ["Name", "Email", "Phone"]
      const source = `\uFEFF${terminator}${header.join(delimiter)}${terminator}${quoted}${delimiter}"team@example.test"${delimiter}${pad}""${pad}${terminator}Acme${otherDelimiter} Inc.${delimiter}second@example.test${delimiter}`
      const seen: string[][] = []
      await expect(importCsvRows(source, async (row, labels) => {
        expect(labels).toEqual(header)
        seen.push(row)
      })).resolves.toEqual({ imported: 2, failed: 0 })
      expect(seen).toEqual([
        [`${pad}${name}${pad}`, "team@example.test", pad + pad],
        [`Acme${otherDelimiter} Inc.`, "second@example.test", ""],
      ])
      // Confirm our actual export dialect still round-trips valid data.
      const output = buildCsv([header, [name, "team@example.test", ""]])
      const roundTrip: string[][] = []
      await importCsvRows(output, async (row) => { roundTrip.push(row) })
      expect(roundTrip).toEqual([[name, "team@example.test", ""]])
    }
  })

  it("одна колонка не теряет кавычки, разделители или переводы строк", async () => {
    const seen: string[][] = []
    const collect = async (cells: string[]) => { seen.push(cells) }
    const source = 'Name\r" A ""North""; ,\nB\rC "'
    await expect(importCsvRows(source, collect)).resolves.toEqual({ imported: 1, failed: 0 })
    expect(seen).toEqual([[' A "North"; ,\nB\rC ']])
    seen.length = 0
    await expect(importCsvRows('Name\rFirst\rA "North"', collect)).rejects.toBeInstanceOf(CsvInputError)
    expect(seen).toEqual([])
  })

})
