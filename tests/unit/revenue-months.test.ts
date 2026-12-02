import { afterAll, describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { readdirSync } from "node:fs"
import path from "node:path"
import { formatMonthLabel, monthKeyInZone, monthRange } from "@/lib/labels"

/**
 * Гейт W5: у метки времени ровно один календарный месяц В ПОЯСРЕ ТОГО, КТО ЕЁ
 * ЧИТАЕТ. До правки «Выручка по месяцам» резала closedAt через
 * `toISOString().slice(0, 7)`: сделка, закрытая 31.12 23:00Z, на карточке
 * читалась как «Закрыта: 01.01.2027», а на графике лежала в декабре.
 */

const originalTz = process.env.TZ

function inZone<T>(tz: string, run: () => T): T {
  process.env.TZ = tz
  try {
    return run()
  } finally {
    if (originalTz === undefined) delete process.env.TZ
    else process.env.TZ = originalTz
  }
}

// 31.12.2026 23:00 UTC: в UTC+3 это уже январь 2027, за океаном — всё ещё декабрь.
const YEAR_EDGE = new Date("2026-12-31T23:00:00.000Z")
// Середина месяца: её ни один пояс не переносит — это опора, на которой
// «смена пояса» не превращается в «всё разъехалось».
const MID_MONTH = new Date("2026-11-15T09:30:00.000Z")

describe("пояс процесса не участвует: месяц считается по переданному поясу", () => {
  it("UTC+3 относит границу года к январю, UTC и запад — к декабрю", () => {
    expect(monthKeyInZone(YEAR_EDGE, "Europe/Moscow")).toBe("2027-01")
    expect(monthKeyInZone(YEAR_EDGE, "UTC")).toBe("2026-12")
    expect(monthKeyInZone(YEAR_EDGE, "America/New_York")).toBe("2026-12")
  })

  for (const hostTz of ["UTC", "America/Los_Angeles", "Asia/Tokyo"]) {
    it(`ответ не зависит от TZ процесса (хост: ${hostTz})`, () => {
      inZone(hostTz, () => {
        expect(monthKeyInZone(YEAR_EDGE, "Europe/Moscow")).toBe("2027-01")
        expect(monthKeyInZone(MID_MONTH, "Asia/Kolkata")).toBe("2026-11")
      })
    })
  }

  it("получасовые пояса и дата-строка тоже попадают в свой месяц", () => {
    expect(monthKeyInZone(new Date("2026-05-31T18:45:00Z"), "Asia/Kathmandu")).toBe("2026-06")
    expect(monthKeyInZone("2026-05-31T18:45:00Z", "UTC")).toBe("2026-05")
  })

  it("битое значение — пустая строка, а выдуманный день живёт в своём месяце", () => {
    expect(monthKeyInZone("не дата", "UTC")).toBe("")
    // Node переносит 30 февраля на 2 марта (см. isoDaySchema в validation.ts):
    // хелпер обязан отдать март, а не выдумать несуществующий февраль.
    expect(monthKeyInZone(new Date("2026-02-30T00:00:00Z"), "UTC")).toBe("2026-03")
  })

  it("пояс по умолчанию — UTC, а не пояс машины", () => {
    inZone("America/New_York", () => {
      expect(monthKeyInZone(YEAR_EDGE)).toBe("2026-12")
    })
  })
})

describe("monthRange: ось непрерывна, но не бесконечна", () => {
  it("заполняет пропуски, включая переход через год", () => {
    expect(monthRange("2026-11", "2027-02")).toEqual([
      "2026-11", "2026-12", "2027-01", "2027-02",
    ])
  })

  it("один месяц — одна точка; пустой месяц не исчезает с оси", () => {
    expect(monthRange("2026-07", "2026-07")).toEqual(["2026-07"])
  })

  it("битый ключ, месяц вне 1..12 и обратный порядок не дают оси", () => {
    expect(monthRange("", "2026-02")).toEqual([])
    expect(monthRange("2026-13", "2026-14")).toEqual([])
    expect(monthRange("2026-05", "2026-03")).toEqual([])
  })

  it("потолок длины защищает ось от выдуманной даты в базе", () => {
    expect(monthRange("2026-01", "9999-12")).toEqual([])
    expect(monthRange("2026-01", "2026-03", 2)).toEqual([])
    expect(monthRange("2026-01", "2026-03", 3)).toEqual(["2026-01", "2026-02", "2026-03"])
  })
})

describe("месяц на оси — по-русски, а не техническим ключом", () => {
  it("«ГГГГ-ММ» → «нояб. 2026»", () => {
    expect(formatMonthLabel("2026-11")).toBe("нояб. 2026")
    expect(formatMonthLabel("2027-01")).toBe("янв. 2027")
  })

  it("битый или пустой ключ — прочерк, а не Invalid Date", () => {
    expect(formatMonthLabel(null)).toBe("—")
    expect(formatMonthLabel(undefined)).toBe("—")
    expect(formatMonthLabel("")).toBe("—")
    expect(formatMonthLabel("ноябрь")).toBe("—")
    expect(formatMonthLabel("2026-13")).toBe("—")
    expect(formatMonthLabel("2026-1")).toBe("—")
  })
})

/**
 * Статический ratchet: календарный ключ нельзя получать срезом мгновенного
 * значения. Срез по Гринвичу — ровно тот источник, из-за которого график
 * расходился с карточкой сделки.
 */
describe("гейт: в src/ месяц не режут через toISOString", () => {
  const SRC_DIR = path.resolve(process.cwd(), "src")

  function tsFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) return tsFiles(full)
      return entry.isFile() && /\.(ts|tsx)$/.test(entry.name) ? [full] : []
    })
  }

  const files = tsFiles(SRC_DIR)

  it("сканируем достаточно файлов, чтобы гейт не был пустым", () => {
    expect(files.length).toBeGreaterThan(60)
  })

  it("ни один файл не режет instant на календарные ключи", () => {
    const offenders: string[] = []
    for (const file of files) {
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (line.trimStart().startsWith("//") || line.trimStart().startsWith("*")) return
          if (/\.toISOString\(\)\.slice\(/.test(line)) {
            offenders.push(
              `${path.relative(process.cwd(), file)}:${index + 1} UTC-срез метки → ${line.trim()}`
            )
          }
        })
    }
    expect(offenders).toEqual([])
  })

  it("сама группировка выручки идёт через monthKeyInZone", () => {
    const source = readFileSync(path.join(SRC_DIR, "server/routers/analytics.ts"), "utf8")
    expect(source).toContain("monthKeyInZone(")
    expect(source).toContain("sumByCurrency(")
  })
})

afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ
  else process.env.TZ = originalTz
})
