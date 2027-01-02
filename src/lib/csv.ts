export type CsvCell = string | number | null | undefined

/**
 * Builds a UTF-8 CSV (semicolon separated, BOM for Excel) and triggers download.
 * Must be called from a client-side event handler.
 *
 * Защита от CSV-инъекций (CWE-1236): ячейка, начинающаяся с `= + - @` (после
 * пробелов тоже), Tab или CR, получает префикс `'` — Excel/LibreOffice трактуют
 * её как текст, а не формулу. Побочный эффект: телефоны "+7..." хранятся как
 * текст — для телефонов это правильно (иначе Excel съедает плюс).
 */
const INJECTION_LEAD = /^[\s]*[=+\-@\t\r]/

function escapeCell(cell: CsvCell): string {
  const value = cell == null ? "" : String(cell)
  const safe = INJECTION_LEAD.test(value) ? `'${value}` : value
  return `"${safe.replace(/"/g, '""')}"`
}

export function buildCsv(rows: CsvCell[][]): string {
  return (
    "\uFEFF" +
    rows.map((row) => row.map(escapeCell).join(";")).join("\r\n")
  )
}

export function downloadCsv(filename: string, rows: CsvCell[][]) {
  saveCsvText(filename, buildCsv(rows))
}

/**
 * Сохраняет уже собранный CSV (W4): выгрузку сделок/компаний/контактов строит
 * сервер, потому что список на экране — страница, а в файл обязаны попасть все
 * подходящие строки. Отдельная функция нужна затем, чтобы у клиентской и
 * серверной выгрузки был один путь записи файла, а не два отдельных.
 */
export function saveCsvText(filename: string, content: string) {
  const blob = new Blob([content], { type: "text/csv;charset=utf-8;" })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

/** Read only the first nonblank logical record. Punctuation in quoted labels is data. */
function headerDelimiter(text: string): ";" | "," | undefined {
  let quoted = false
  let hasValue = false
  let commas = 0
  let semicolons = 0

  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '"') {
      if (quoted && text[i + 1] === '"') {
        hasValue = true
        i++
      } else {
        quoted = !quoted
      }
    } else if (!quoted && char === "\n") {
      if (hasValue) break
      commas = 0
      semicolons = 0
    } else if (!quoted && char === ",") {
      commas++
    } else if (!quoted && char === ";") {
      semicolons++
    } else if (!hasValue && char.trim() !== "") {
      hasValue = true
    }
  }
  if (!commas && !semicolons) return undefined // A single-column header.
  return semicolons >= commas ? ";" : "," // Prefer our export dialect on a tie.
}

/** Parse semicolon or comma CSV without treating both as separators in the same file. */
export function parseCsvLines(text: string): string[][] {
  text = text.replace(/^\uFEFF/, "")
  const delimiter = headerDelimiter(text)
  const rows: string[][] = []
  let row: string[] = []
  let cell = ""
  let inQuotes = false

  const pushCell = () => {
    row.push(cell)
    cell = ""
  }
  const pushRow = () => {
    pushCell()
    if (row.some((c) => c.trim() !== "")) rows.push(row)
    row = []
  }

  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        cell += char
      }
    } else if (char === '"') {
      inQuotes = true
    } else if (char === delimiter) {
      pushCell()
    } else if (char === "\n") {
      pushRow()
    } else if (char !== "\r") {
      cell += char
    }
  }
  // An unclosed quote makes every subsequent newline ambiguous. Fail before any row is imported.
  if (inQuotes) throw new CsvInputError("В CSV не закрыты кавычки. Проверьте файл и повторите импорт.")
  if (cell !== "" || row.length > 0) pushRow()
  return rows
}

/** File-level problems can be shown directly without exposing cell contents. */
export class CsvInputError extends Error {}

// Only phone-shaped international numbers may lose the apostrophe inserted
// by spreadsheet-safe CSV export. Keep arbitrary text/formula-like cells and
// every other field untouched; export still applies the existing protection.
function importPhone(cell: string | undefined): string | undefined {
  const value = cell?.trim()
  if (!value) return undefined
  return /^'\+[0-9][0-9 ().-]*$/.test(value) ? value.slice(1) : value
}

// Four leading cells keep the legacy positional import contract. Interpret the
// fifth cell only when the header identifies that entity's writable export field.
export function companyCsvInput(cells: string[], header: readonly string[]) {
  return {
    name: cells[0]?.trim() || "",
    email: cells[1]?.trim() || undefined,
    phone: importPhone(cells[2]),
    website: cells[3]?.trim() || undefined,
    ...(header[4]?.trim() === "Адрес" && cells[4]?.trim() ? { address: cells[4].trim() } : {}),
  }
}

export function contactCsvInput(cells: string[], header: readonly string[]) {
  return {
    firstName: cells[0]?.trim() || "",
    lastName: cells[1]?.trim() || undefined,
    email: cells[2]?.trim() || undefined,
    phone: importPhone(cells[3]),
    ...(header[4]?.trim() === "Должность" && cells[4]?.trim() ? { position: cells[4].trim() } : {}),
  }
}

/** CSV-файл без строк с данными (только заголовок или пустой). */
export class EmptyCsvError extends CsvInputError {}

/**
 * Импортирует строки данных CSV (первая строка = заголовок) через колбэк.
 * Ошибка отдельной строки не прерывает импорт — она считается в `failed`.
 * Чистая логика без DOM — используется ImportCsvButton и unit-тестами.
 */
export async function importCsvRows(
  text: string,
  importRow: (cells: string[], header: readonly string[]) => Promise<unknown>,
): Promise<{ imported: number; failed: number }> {
  const rows = parseCsvLines(text)
  if (rows.length < 2) {
    throw new EmptyCsvError(
      "В файле нет строк с данными (нужны заголовок и хотя бы одна строка)"
    )
  }
  let imported = 0
  let failed = 0
  for (const cells of rows.slice(1)) {
    try {
      await importRow(cells, rows[0])
      imported++
    } catch {
      failed++
    }
  }
  return { imported, failed }
}
