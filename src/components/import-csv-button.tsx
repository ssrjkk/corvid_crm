"use client"

import { useRef, useState } from "react"
import { FileUp } from "lucide-react"
import { toast } from "sonner"
import { importCsvRows, CsvInputError } from "@/lib/csv"
import { Button } from "@/components/ui/button"

/**
 * Импорт строк из CSV-файла. parseRow получает ячейки строки без заголовка
 * и возвращает input мутации; ошибки отдельных строк не прерывают импорт.
 */
export const MAX_CSV_BYTES = 5 * 1024 * 1024 // защита от гигантских файлов
// Мегабайты в тексте ошибки выводятся из константы: иначе при смене потолка
// тост продолжал бы обещать прежний лимит (README от этого уже guarded
// гейтом docs-counters, а UI — нет).
const MAX_CSV_MB = MAX_CSV_BYTES / (1024 * 1024)
export function ImportCsvButton({
  importRow,
  onDone,
  label = "Импорт",
}: {
  importRow: (cells: string[], header: readonly string[]) => Promise<unknown>
  onDone: () => void
  label?: string
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)

  const handleFile = async (file: File) => {
    if (file.size > MAX_CSV_BYTES) {
      toast.error(`Файл слишком большой (лимит ${MAX_CSV_MB} МБ)`)
      if (inputRef.current) inputRef.current.value = ""
      return
    }
    setBusy(true)
    try {
      const text = await file.text()
      const { imported, failed } = await importCsvRows(text, importRow)
      toast.success(`Импортировано: ${imported}${failed ? `, пропущено: ${failed}` : ""}`)
      onDone()
    } catch (error) {
      if (error instanceof CsvInputError) {
        toast.error(error.message)
      } else {
        toast.error("Не удалось прочитать файл")
      }
    } finally {
      setBusy(false)
      if (inputRef.current) inputRef.current.value = ""
    }
  }

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept=".csv,text/csv"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void handleFile(file)
        }}
      />
      <Button variant="outline" disabled={busy} onClick={() => inputRef.current?.click()}>
        <FileUp className="mr-2 h-4 w-4" />
        {busy ? "Импорт…" : label}
      </Button>
    </>
  )
}
