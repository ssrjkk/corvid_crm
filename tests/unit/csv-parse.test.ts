import { describe, expect, it } from "vitest"
import { importCsvRows, parseCsvLines } from "@/lib/csv"

describe("parseCsvLines", () => {
  it("разбирает простые строки с ;", () => {
    expect(parseCsvLines("Name\nExample, Inc.; East")).toEqual([["Name"], ["Example, Inc.; East"]])
    expect(parseCsvLines("Имя;Email\nИван;ivan@x.ru")).toEqual([
      ["Имя", "Email"],
      ["Иван", "ivan@x.ru"],
    ])
  })

  it("экранированные кавычки и ; внутри кавычек", () => {
    expect(parseCsvLines('"a;b";"с ""кавычками"""')).toEqual([["a;b", 'с "кавычками"']])
  })

  it("пропускает пустые строки при CR, LF и CRLF", async () => {
    for (const [headerEnd, rowEnd] of [["\r", "\r"], ["\n", "\r"], ["\r", "\r\n"], ["\r\n", "\n"]]) {
      // Only the header determines the dialect: punctuation and line endings inside quotes are data.
      const source = `\uFEFF${headerEnd}Name,Note${headerEnd}Alpha,"A;B;C\r\nD"${rowEnd}${rowEnd}Beta,"E\rF"${rowEnd}`
      const seen: string[][] = []
      const result = await importCsvRows(source, async (cells, header) => {
        seen.push([...header, ...cells])
      })
      expect(result).toEqual({ imported: 2, failed: 0 })
      expect(seen).toEqual([["Name", "Note", "Alpha", "A;B;C\r\nD"], ["Name", "Note", "Beta", "E\rF"]])
    }
    expect(parseCsvLines("a;b\r\n\r\nc;d\r\n")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ])
  })

  it("принимает запятую как разделитель", () => {
    const input = '\uFEFF\r\n"Name; alias; ""short""\nlabel",Email\r\nExample; Inc.,team@example.test'
    expect(parseCsvLines(input)).toEqual([
      ['Name; alias; "short"\nlabel', "Email"],
      ["Example; Inc.", "team@example.test"],
    ])
    expect(parseCsvLines("a,b\nc,d")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ])
  })
})
