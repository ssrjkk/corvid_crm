import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"

/**
 * Публичный роут приёма заявок обязан оставаться в документации.
 *
 * golang-style проверки «README существует» здесь бесполезны: смысл держит одна
 * связка «файл роута ↔ строка в README». Роут — источник правды, поэтому путь
 * берётся из его расположения на диске, а не переписывается руками: переименование
 * маршрута без правки README снова сделает гейт красным.
 *
 * README в corvid не является справочником API (списков маршрутов в репо нет),
 * поэтому проверяется ровно факт упоминания нового публичного эндпоинта в обеих
 * языковых версиях — там, где оператор ищет способ его включить.
 */

const ROOT = process.cwd()
const DOCS = ["README.md", "README.ru.md"]
// Путь каталога роута внутри `src/app` — он же URL (app-router): /api/webhooks/verso.
const ROUTE_DIR = path.join("api", "webhooks", "verso")
const ROUTE_FILE = path.join("src", "app", ROUTE_DIR, "route.ts")

describe("документация приёма заявок из verso", () => {
  it("роут существует и назван в обоих README", () => {
    expect(fs.existsSync(path.join(ROOT, ROUTE_FILE)), `нет файла ${ROUTE_FILE}`).toBe(true)

    const endpoint = "/" + ROUTE_DIR.split(path.sep).join("/")
    expect(endpoint).toBe("/api/webhooks/verso")

    for (const file of DOCS) {
      const doc = fs.readFileSync(path.join(ROOT, file), "utf8")
      expect(doc, `${file}: эндпоинт ${endpoint} не документирован`).toContain(endpoint)
    }
  })
})
