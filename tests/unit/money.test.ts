import { describe, expect, it } from "vitest"
import Database from "better-sqlite3"
import { readFileSync } from "node:fs"
import path from "node:path"
import { invoiceTotal, lineTotal, roundMoney, type MoneyItem } from "@/lib/money"

/**
 * V26 «Целостность»: вся денежная арифметика — через @/lib/money,
 * с приведением к копейкам. Флоат-артефакты (0.1 × 3 = 0.30000000000000004)
 * не должны попадать в сводки, строки счёта и экспорт.
 */
describe("roundMoney", () => {
  it("убирает флоат-артефакты", () => {
    expect(roundMoney(0.1 * 3)).toBe(0.3)
    expect(roundMoney(0.1 + 0.2)).toBe(0.3)
    expect(roundMoney(2.675 * 1000)).toBe(2675)
  })

  it("округляет до копеек", () => {
    expect(roundMoney(1234.567)).toBe(1234.57)
    expect(roundMoney(10)).toBe(10)
  })

  it("ties считаются по десятичной записи, а не по двоичной", () => {
    // Наивный путь теряет ещё до округления: 1.005*100 = 100.49999999999999 и
    // 0.145*100 = 14.499999999999998, то есть 1.00 и 0.14 вместо 1.01 и 0.15.
    expect(roundMoney(1.005)).toBe(1.01)
    expect(roundMoney(0.145)).toBe(0.15)
    // Экспоненциальная запись остаётся на float-пути: она вне денежного домена.
    expect(roundMoney(1e-7)).toBe(0)
  })
})

describe("lineTotal", () => {
  it("qty × price без артефактов", () => {
    expect(lineTotal({ qty: 0.1, price: 3 })).toBe(0.3)
    expect(lineTotal({ qty: 3, price: 3333.33 })).toBe(9999.99)
    expect(lineTotal({ qty: 1.5, price: 19.99 })).toBe(29.99)
  })
})

describe("invoiceTotal", () => {
  it("итого = сумма строк, приведённых к копейкам (инвариант печати)", () => {
    const items = [
      { qty: 0.1, price: 3 },
      { qty: 0.2, price: 0.1 },
    ]
    const total = invoiceTotal(items)
    // Сырая арифметика дала бы 0.32000000000000006.
    expect(total).toBe(0.32)
    const sumOfLines = items.reduce((s, item) => s + lineTotal(item), 0)
    expect(total).toBe(sumOfLines)
  })

  it("большие суммы стабильны", () => {
    const items = [
      { qty: 2, price: 50000 },
      { qty: 1, price: 30000.33 },
    ]
    expect(invoiceTotal(items)).toBe(130000.33)
  })

  it("пустой счёт = 0", () => {
    expect(invoiceTotal([])).toBe(0)
  })
})

/**
 * Эталон — точная десятильная арифметика по строке числа, независимая от
 * src/lib/money.ts: там произведение считается целыми копейками через
 * Math.round(value*100), здесь множители разбираются из записи «171.74» в
 * BigInt с масштабом, и округление от нуля делается сдвигом запятой. Общий у
 * них только смысл задачи, поэтому сверка имеет смысл как проверка.
 */
function decimal(value: string): { digits: bigint; scale: number } {
  const [whole, frac = ""] = value.split(".")
  return { digits: BigInt(whole + frac), scale: frac.length }
}

/** Копейки точного произведения двух десятичных дробей, округление от нуля. */
function exactKopecks(qty: string, price: string): bigint {
  const q = decimal(qty)
  const p = decimal(price)
  const prod = q.digits * p.digits
  const scale = q.scale + p.scale
  if (scale <= 2) return prod * 10n ** BigInt(2 - scale)
  const k = BigInt(scale - 2)
  return (prod + 5n * 10n ** (k - 1n)) / 10n ** k
}

const cents = (n: number): string => `${Math.trunc(n / 100)}.${String(n % 100).padStart(2, "0")}`

/** Детерминированный LCG: прогон воспроизводится по номерам итерации. */
function lcg(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 0x1_0000_0000
  }
}

describe("money против точного десятильного эталона", () => {
  it("ties: произведение ровно в полкопейки округляется от нуля", () => {
    // 171.74 × 6374.75 = 1094799.565 — float-произведение хранится как
    // ...5599999, и прежний Math.round(qty*price*100)/100 давал .56.
    expect(lineTotal({ qty: 171.74, price: 6374.75 })).toBe(1094799.57)
    // Классика двоичных ties: 2.675 на float-умножении даёт ровно 267.5
    // (а 1.005 — уже 100.49999999999999), и округление от нуля здесь совпадает
    // с десятильным эталоном: 2.68.
    expect(lineTotal({ qty: 2.675, price: 1 })).toBe(2.68)
    expect(exactKopecks("171.74", "6374.75")).toBe(109479957n)
  })

  it("5000 пар на домене схемы совпадают с эталоном", () => {
    const next = lcg(20261206)
    let floatWrong = 0
    for (let i = 0; i < 5000; i++) {
      const q = cents(1 + Math.floor(next() * 200_000))
      const p = cents(Math.floor(next() * 4_000_000_000))
      const qty = Number(q)
      const price = Number(p)
      const want = Number(exactKopecks(q, p)) / 100
      expect(lineTotal({ qty, price }), `${q} × ${p}`).toBe(want)
      const naive = Math.round(qty * price * 100) / 100
      if (naive !== want) floatWrong += 1
    }
    // Антивакуум: если бы на этом домене float никогда не ошибался, вся
    // целочисленная ветка была бы декорацией. Замер: 16 ошибок из 4000.
    expect(floatWrong, "float-путь совпал с эталоном на всём прогоне — тест ничего не проверяет").toBeGreaterThan(0)
  })

  it("итог счёта = сумма напечатанных строк на том же прогоне", () => {
    const next = lcg(777)
    for (let i = 0; i < 500; i++) {
      const items = Array.from({ length: 1 + Math.floor(next() * 6) }, () => ({
        qty: Number(cents(1 + Math.floor(next() * 200_000))),
        price: Number(cents(Math.floor(next() * 4_000_000_000))),
      }))
      const sumOfLines = items.reduce((s, item) => s + Math.round(lineTotal(item) * 100), 0)
      expect(invoiceTotal(items)).toBe(sumOfLines / 100)
    }
  })

  it("за пределами домена «не грубее копейки» целочисленный путь не эквивалентен", () => {
    // Держит границу moneySchema/invoiceItemSchema; здесь — честная запись
    // следствия: 0.001 шт. сворачивается в 0, а 1.005 шт. — в 1.00.
    expect(lineTotal({ qty: 0.001, price: 100 })).toBe(0)
    expect(lineTotal({ qty: 1.005, price: 1 })).toBe(1)
  })
})

/**
 * Пересчёт итога в миграции 20261206000000 — это вторая запись той же
 * арифметики, на языке SQL. Пока она совпадает с lineTotal, печать сходится;
 * как только кто-то упростит её до ROUND(qty*price, 2), строки снова разойдутся
 * с «Итого» — ровно тот дефект, из-за которого колонку и вводили. Поэтому SQL
 * читается из файла миграции и прогоняется на in-memory базе против invoiceTotal.
 */
const NEW_MIGRATION = path.join(
  process.cwd(),
  "prisma/migrations/20261206000000_invoice_total_integer_kopecks/migration.sql",
)
// Та же выборка, но из уже применённой миграции: контраст берётся из её текста,
// а не из пересказа — иначе тест ругался бы на свою же строку.
const OLD_MIGRATION = path.join(
  process.cwd(),
  "prisma/migrations/20261202000000_invoice_total_and_list_indexes/migration.sql",
)

function recomputeStatement(file: string): string {
  const sql = readFileSync(file, "utf8")
  const found = [...sql.matchAll(/UPDATE "Invoice" SET "total" =[\s\S]*?;/g)].map((m) => m[0])
  expect(found.length, `в ${path.basename(path.dirname(file))} не нашли UPDATE Invoice.total`).toBe(1)
  return found[0]
}

function totalsAfter(statements: string[], invoices: MoneyItem[][]): number[] {
  const db = new Database(":memory:")
  db.exec(`CREATE TABLE "Invoice" ("id" TEXT PRIMARY KEY, "total" REAL NOT NULL DEFAULT 0);
           CREATE TABLE "InvoiceItem" ("id" TEXT PRIMARY KEY, "invoiceId" TEXT, "qty" REAL, "price" REAL);`)
  // id с дополнением до трёх знаков: ORDER BY "id" иначе сортирует inv10 раньше inv2.
  invoices.forEach((items, i) => {
    const id = `inv${String(i).padStart(3, "0")}`
    db.prepare(`INSERT INTO "Invoice" ("id", "total") VALUES (?, 0)`).run(id)
    items.forEach((item, j) =>
      db
        .prepare(`INSERT INTO "InvoiceItem" ("id", "invoiceId", "qty", "price") VALUES (?, ?, ?, ?)`)
        .run(`it${id}-${j}`, id, item.qty, item.price),
    )
  })
  for (const statement of statements) db.exec(statement)
  return db
    .prepare(`SELECT "total" FROM "Invoice" ORDER BY "id"`)
    .all()
    .map((row: { total: number }) => row.total)
}

describe("пересчёт итога в SQL совпадает с money.ts", () => {
  it("миграция на ties даёт ровно то же, что invoiceTotal", () => {
    const sets: MoneyItem[][] = [
      [{ qty: 171.74, price: 6374.75 }],
      [
        { qty: 3, price: 3333.33 },
        { qty: 1.5, price: 19.99 },
      ],
      [],
      [{ qty: 0.1, price: 0.1 }],
    ]
    expect(totalsAfter([recomputeStatement(NEW_MIGRATION)], sets)).toEqual(sets.map((s) => invoiceTotal(s)))
  })

  it("старая формулировка ROUND() на том же наборе врёт (антивакуум)", () => {
    const sets: MoneyItem[][] = [[{ qty: 171.74, price: 6374.75 }]]
    const legacy = totalsAfter([recomputeStatement(OLD_MIGRATION)], sets)
    expect(legacy[0]).toBe(1094799.56)
    expect(legacy[0]).not.toBe(invoiceTotal(sets[0]))
  })

  it("200 случайных счетов: SQL и invoiceTotal сходятся до копейки", () => {
    const statement = recomputeStatement(NEW_MIGRATION)
    const next = lcg(4242)
    const invoices: MoneyItem[][] = Array.from({ length: 200 }, () =>
      Array.from({ length: 1 + Math.floor(next() * 5) }, () => ({
        qty: Number(cents(1 + Math.floor(next() * 100_000))),
        price: Number(cents(Math.floor(next() * 2_000_000_000))),
      })),
    )
    const got = totalsAfter([statement], invoices)
    expect(got).toEqual(invoices.map((items) => invoiceTotal(items)))
  })
})
