import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { execSync, spawnSync } from "node:child_process"
import Database from "better-sqlite3"
import fs from "node:fs"
import path from "node:path"
import { invoiceTotal } from "@/lib/money"

/**
 * Гейт W4.4: `scripts/seed-demo.mjs` обещает идемпотентность («сеются ТОЛЬКО в
 * пустые таблицы») и является единственным источником данных для e2e в CI. Ни
 * того, ни другого раньше замером не подтверждали: скрипт запускали один раз и
 * верили комментарию.
 *
 * Отдельная БД, а не test.db: идемпотентность проверяется сравнением точных
 * счётчиков, а в test.db к моменту прогона уже лежат строки из других файлов
 * (`fileParallelism: false`, но таблицы общие). Плюс прямые INSERT'ы скрипта
 * прошли бы мимо `resetDb()`, и следующий файл увидел бы демо-данные.
 *
 * Мутация M40a — заменить `total` в прямом INSERT на 0: краснеет «итог каждого
 * счёта равен сумме его позиций» с `{"stored":0,"sum":60000}` — ровно тот
 * дефект, который волна 4 закрыла. M40b — ослабить проверку на Deal
 * (`dealCount === 0` → `dealCount >= 0`): краснеет «второй запуск не добавляет
 * ни одной строки» с `Deal: 1 → 2`.
 */

const DB_PATH = path.join(process.cwd(), "seed-demo-drift.db")
const DB_URL = `file:${DB_PATH}`
const TABLES = [
  "user",
  "account",
  "PipelineStage",
  "Company",
  "Contact",
  "Deal",
  "Invoice",
  "InvoiceItem",
  "Project",
  "Lead",
]

let db: Database.Database

function runSeed(): { status: number; out: string } {
  const res = spawnSync(process.execPath, ["scripts/seed-demo.mjs"], {
    encoding: "utf8",
    env: { ...process.env, DATABASE_URL: DB_URL },
  })
  return {
    status: res.status ?? -1,
    out: `${res.stdout ?? ""}${res.stderr ?? ""}`,
  }
}

function counts(): Record<string, number> {
  return Object.fromEntries(
    TABLES.map((t) => [
      t,
      (db.prepare(`SELECT COUNT(*) AS c FROM "${t}"`).get() as { c: number }).c,
    ]),
  )
}

beforeAll(() => {
  fs.rmSync(DB_PATH, { force: true })
  // Open without truncating. Prisma on Windows needs an existing SQLite file.
  fs.closeSync(fs.openSync(DB_PATH, "a"))
  execSync("npx prisma migrate deploy", {
    stdio: "pipe",
    env: { ...process.env, DATABASE_URL: DB_URL },
  })
  db = new Database(DB_PATH)
  // migrate deploy на холодном кеше Prisma — не 10 секунд: под параллельной
  // нагрузкой vitest стандартный hookTimeout срабатывал ложно.
}, 120_000)

afterAll(() => {
  db?.close()
  fs.rmSync(DB_PATH, { force: true })
})

describe("seed-demo: повторный запуск и честный итог (W4.4)", () => {
  it("первый запуск наполняет базу, а не оставляет её пустой", () => {
    const first = runSeed()
    expect(first.status, `seed упал: ${first.out}`).toBe(0)
    const after = counts()
    expect(after.user).toBe(2)
    expect(after.account).toBe(2)
    expect(after.PipelineStage).toBe(5)
    expect(after.Company).toBe(1)
    expect(after.Contact).toBe(1)
    expect(after.Deal).toBe(1)
    expect(after.Project).toBe(1)
    expect(after.Invoice).toBe(1)
    // Два счёта-позиции — то, чем e2e сверяет печать и список.
    expect(after.InvoiceItem).toBe(2)
    // Демо-лид + a11y-анкер «Пётр Галкин».
    expect(after.Lead).toBe(2)
  })

  it("второй запуск не добавляет ни одной строки", () => {
    const before = counts()
    const second = runSeed()
    expect(second.status, `seed упал: ${second.out}`).toBe(0)
    expect(counts(), "повторный запуск наплодил строк").toEqual(before)
    // «created:» по бизнес-таблицам означало бы, что ветка «только в пустые
    // таблицы» не сработала; для аккаунтов допустим только «updated:».
    const created = second.out
      .split(/\r?\n/)
      .filter((line) => line.startsWith("created:"))
    expect(created, `создано заново: ${created.join(" | ")}`).toEqual([])
  })

  it("итог каждого счёта равен сумме его позиций", () => {
    // W4 хранит `Invoice.total`, и список/печать/сводка показывают именно его.
    // Прямой INSERT мимо `invoiceTotal` дал бы счёт «0 ₽» при двух позициях на
    // 60 000 — витрина и e2e разошлись бы с печатью.
    const invoices = db
      .prepare("SELECT id, number, total FROM Invoice ORDER BY number")
      .all() as { id: string; number: string; total: number }[]
    expect(invoices.length).toBeGreaterThan(0)
    const drifted = invoices.map((inv) => {
      const items = db
        .prepare("SELECT qty, price FROM InvoiceItem WHERE invoiceId = ?")
        .all(inv.id) as { qty: number; price: number }[]
      return { number: inv.number, stored: inv.total, sum: invoiceTotal(items) }
    })
    expect(
      drifted.filter((row) => row.stored !== row.sum),
      `итог в таблице ≠ сумма строк: ${JSON.stringify(drifted)}`,
    ).toEqual([])
  })
})
