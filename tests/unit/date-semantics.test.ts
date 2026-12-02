import { afterAll, describe, expect, it } from "vitest"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import {
  dateOnlyAnchor,
  formatDate,
  formatDateOnly,
  isPastDateOnly,
  isoDateOnly,
  isoLocalDay,
} from "@/lib/labels"

/**
 * Гейт W2: у поля есть ровно один календарный день, и экран, CSV и
 * <input type="date"> обязаны показывать именно его. Раньше CSV резал
 * «createdAt» по UTC, а экран — по локальной зоне: в одной и той же таблице
 * сделка, созданная в 01:40, жила на двух датах сразу.
 */

const originalTz = process.env.TZ

// Разные смещения, включая получасовое: ±часовые сдвиг ловится и на одном
// западном поясе, но +5:30 дополнительно отсекает «округлим до часа» идеи.
const ZONES = [
  { tz: "America/New_York", decOffset: 300, stampDay: "2026-12-04" },
  { tz: "Europe/Moscow", decOffset: -180, stampDay: "2026-12-05" },
  { tz: "Asia/Kolkata", decOffset: -330, stampDay: "2026-12-05" },
] as const

function inZone<T>(tz: string, run: () => T): T {
  process.env.TZ = tz
  return run()
}

/** «дд.мм.гггг» с экрана → «гггг-мм-дд», чтобы сравнивать со строкой CSV. */
function isoOf(screenDate: string) {
  const parts = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(screenDate)
  if (!parts) throw new Error(`Не экранная дата: ${screenDate}`)
  return `${parts[3]}-${parts[2]}-${parts[1]}`
}

// Поле «дата без времени»: форма отдаёт "2026-12-05", БД хранит полночь UTC.
const DATE_ONLY = new Date("2026-12-05T00:00:00.000Z")
// Метка времени: 22:30 4 декабря по Гринвичу = вечер 4-го в Нью-Йорке и
// начало ночи 5-го в Москве. Ровно тот случай, где UTC-сре́з врал.
const STAMP = new Date("2026-12-04T22:30:00.000Z")

describe("гейт: смена TZ внутри процесса действительно работает", () => {
  it("иначе весь файл молча превращается в no-op", () => {
    const offsets = ZONES.map(({ tz, decOffset }) =>
      inZone(tz, () => {
        const offset = new Date("2026-12-05T12:00:00Z").getTimezoneOffset()
        expect(offset).toBe(decOffset)
        return offset
      })
    )
    expect(new Set(offsets).size).toBe(ZONES.length)
  })
})

describe("date-only поле: один день на экране, в CSV и в форме", () => {
  for (const { tz } of ZONES) {
    it(`${tz}: «05.12.2026» == «2026-12-05» == то, что в <input type="date">`, () => {
      inZone(tz, () => {
        expect(isoDateOnly(DATE_ONLY)).toBe("2026-12-05")
        expect(formatDateOnly(DATE_ONLY)).toBe("05.12.2026")
        // Якорь — локальный полдень канонического дня: его читают date-fns и
        // Intl в любой зоне, не съезжая на сутки.
        const anchor = dateOnlyAnchor(DATE_ONLY)
        expect(anchor.getHours()).toBe(12)
        expect(anchor.getDate()).toBe(5)
        expect(anchor.getMonth()).toBe(11)
        expect(isoOf(formatDate(anchor))).toBe(isoDateOnly(DATE_ONLY))
      })
    })
  }

  it("пустое и битое значения не строят ложную дату", () => {
    expect(isoDateOnly(null)).toBe("")
    expect(isoDateOnly(undefined)).toBe("")
    expect(isoDateOnly("не дата")).toBe("")
    expect(formatDateOnly("не дата")).toBe("—")
    expect(isoLocalDay("не дата")).toBe("")
  })
})

describe("метка времени: CSV отдаёт тот же день, что показывает экран", () => {
  for (const { tz, stampDay } of ZONES) {
    it(`${tz}: ${stampDay}`, () => {
      inZone(tz, () => {
        expect(isoLocalDay(STAMP)).toBe(stampDay)
        expect(isoLocalDay(STAMP)).toBe(isoOf(formatDate(STAMP)))
      })
    })
  }

  it("восточнее UTC вчерашний UTC-день — это уже сегодня (старый срез врал)", () => {
    inZone("Europe/Moscow", () => {
      expect(STAMP.toISOString().slice(0, 10)).toBe("2026-12-04")
      expect(isoLocalDay(STAMP)).toBe("2026-12-05")
    })
  })
})

describe("срок «до Д» покрывает весь день Д", () => {
  for (const { tz } of ZONES) {
    it(`${tz}: просрочка наступает ровно когда локальный день перепрыгнул Д`, () => {
      inZone(tz, () => {
        const due = isoDateOnly(DATE_ONLY)
        for (let ms = Date.UTC(2026, 11, 4, 12); ms <= Date.UTC(2026, 11, 7); ms += 3_600_000) {
          const at = new Date(ms)
          expect(isPastDateOnly(DATE_ONLY, at), at.toISOString()).toBe(isoLocalDay(at) > due)
        }
      })
    })
  }

  it("на своей машине: счёт «до 05.12» не краснел в 04:00 пятого числа", () => {
    inZone("Europe/Moscow", () => {
      const at = new Date("2026-12-05T01:00:00Z") // 04:00 пятого декабря по Москве
      // Старая проверка сравнивала мгновенные значения и уже считала просрочку:
      expect(DATE_ONLY.getTime() < at.getTime()).toBe(true)
      expect(isPastDateOnly(DATE_ONLY, at)).toBe(false)
    })
  })

  it("западнее UTC: полночь срока ещё вчера, а не сегодня", () => {
    inZone("America/New_York", () => {
      const at = new Date("2026-12-05T03:30:00Z") // 22:30 четвёртого декабря по местному
      expect(DATE_ONLY.getTime() < at.getTime()).toBe(true)
      expect(isPastDateOnly(DATE_ONLY, at)).toBe(false)
    })
  })

  it("пустой срок никогда не просрочен", () => {
    expect(isPastDateOnly(null, new Date("2026-12-07T00:00:00Z"))).toBe(false)
    expect(isPastDateOnly("не дата", new Date("2026-12-07T00:00:00Z"))).toBe(false)
  })
})

/**
 * Статический рatchet: экранный код не имеет права сам решать, в какой зоне
 * читать дату. Серверные пути (new Date(input.dueDate) при записи) не трогает.
 */
describe("гейт: календарные поля читаются только через хелперы labels.ts", () => {
  const APP_DIR = path.resolve(process.cwd(), "src/app")

  function tsxFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) return tsxFiles(full)
      return entry.isFile() && /\.(ts|tsx)$/.test(entry.name) ? [full] : []
    })
  }

  const files = tsxFiles(APP_DIR)
  const banned: Array<[string, RegExp]> = [
    ["UTC-сре́з метки времени", /\.toISOString\(\)\.slice\(0,\s*10\)/],
    ["локальный Intl в обход labels", /\.toLocaleDateString\(/],
    ["formatDate по date-only полю", /formatDate\(\s*[\w?.]+\.(dueDate|deadline|startDate)\s*\)/],
    ["new Date по date-only полю", /new Date\(\s*[\w?.]+\.(dueDate|deadline|startDate)\s*\)/],
  ]

  it("сканируем достаточно файлов, чтобы гейт не был пустым", () => {
    expect(files.length).toBeGreaterThan(30)
  })

  it("нарушений нет", () => {
    const offenders: string[] = []
    for (const file of files) {
      const source = readFileSync(file, "utf8")
      source.split("\n").forEach((line, index) => {
        if (line.trimStart().startsWith("//") || line.trimStart().startsWith("*")) return
        for (const [label, pattern] of banned) {
          if (pattern.test(line)) {
            offenders.push(
              `${path.relative(process.cwd(), file)}:${index + 1} ${label} → ${line.trim()}`
            )
          }
        }
      })
    }
    expect(offenders).toEqual([])
  })
})

afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ
  else process.env.TZ = originalTz
})
