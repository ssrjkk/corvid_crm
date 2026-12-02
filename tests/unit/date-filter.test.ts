import { afterAll, describe, expect, it } from "vitest"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { dayInRange, isoLocalDay } from "@/lib/labels"

/**
 * Гейт W4: фильтр «Создана с … по …» обязан отбирать ровно те строки, чьё число
 * напечатано в колонке и в CSV. Раньше границы строились из мгновенных значений:
 * «с» — от полночи UTC (`new Date("ГГГГ-ММ-ДД")`), «по» — от локального конца
 * суток (`setHours(23, 59, 59, 999)`). Две границы в РАЗНЫХ поясах, поэтому
 * список расходился с экраном на разницу зон — и терял свои же строки.
 */

const originalTz = process.env.TZ

function inZone<T>(tz: string, run: () => T): T {
  process.env.TZ = tz
  return run()
}

afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ
  else process.env.TZ = originalTz
})

describe("гейт: пояс процесса влияет на локальный день", () => {
  it("иначе проверки ниже молча превращаются в no-op", () => {
    const inst = new Date("2026-11-28T22:30:00Z")
    const days = ["UTC", "Europe/Moscow", "America/New_York"].map((tz) =>
      inZone(tz, () => isoLocalDay(inst)),
    )
    expect(days).toEqual(["2026-11-28", "2026-11-29", "2026-11-28"])
  })
})

describe("фильтр по дням совпадает с экраном", () => {
  for (const tz of ["UTC", "Europe/Moscow", "America/New_York", "Asia/Kolkata"]) {
    it(`${tz}: каждый миг дня попадает в окно [день, день]`, () => {
      inZone(tz, () => {
        for (let hour = 0; hour < 24; hour++) {
          for (const minute of [0, 30, 59]) {
            // Локальное настенное время: именно его видит пользователь в колонке.
            const at = new Date(2026, 10, 29, hour, minute, 12)
            const day = isoLocalDay(at)
            expect(day, at.toString()).toBe("2026-11-29")
            expect(dayInRange(day, "2026-11-29", "2026-11-29")).toBe(true)
            expect(dayInRange(day, "2026-11-30", "")).toBe(false)
            expect(dayInRange(day, "", "2026-11-28")).toBe(false)
          }
        }
      })
    })
  }

  it("границы открыты, когда их не задали", () => {
    expect(dayInRange("2026-11-29", "", "")).toBe(true)
    expect(dayInRange("2026-11-29", "2026-11-29", "")).toBe(true)
    expect(dayInRange("2026-11-29", "", "2026-11-29")).toBe(true)
  })

  it("регресс UTC+3: строка 01:30 локального дня исчезала из «Создана с 29.11»", () => {
    inZone("Europe/Moscow", () => {
      const at = new Date("2026-11-28T22:30:00Z") // = 29.11 01:30 по Москве
      expect(isoLocalDay(at)).toBe("2026-11-29")
      // Старая граница «с» — полночь UTC — отбрасывала строку, которую экран
      // подписывал 29-м числом:
      expect(at < new Date("2026-11-29")).toBe(true)
      expect(dayInRange(isoLocalDay(at), "2026-11-29", "2026-11-29")).toBe(true)
    })
  })

  it("регресс UTC−5: чужая строка 23:30 оставалась в окне «с 29.11 по 29.11»", () => {
    inZone("America/New_York", () => {
      const at = new Date("2026-11-29T04:30:00Z") // = 28.11 23:30 по местному
      expect(isoLocalDay(at)).toBe("2026-11-28")
      const end = new Date("2026-11-29")
      end.setHours(23, 59, 59, 999)
      // Старая граница «по» пропускала вчерашний вечер внутрь 29-го:
      expect(at <= end).toBe(true)
      expect(dayInRange(isoLocalDay(at), "2026-11-29", "2026-11-29")).toBe(false)
    })
  })

  it("битая метка времени не притворяется днём", () => {
    expect(isoLocalDay("не дата")).toBe("")
    expect(dayInRange("", "2026-11-29", "")).toBe(false)
    expect(dayInRange("", "", "")).toBe(true)
  })
})

/**
 * Статический ratchet: страницы не имеют права заново изобретать границу дня.
 * Плюс позитивное требование: файл с фильтром по дням обязан звать dayInRange —
 * иначе новая страница молча вернётся к мгновенным сравнениям.
 */
describe("гейт: границы дня считает только общий helper", () => {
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
    ["граница дня из мгновенного new Date", /new Date\(\s*date(?:From|To)\s*\)/],
    ["ручной конец суток", /setHours\(\s*23,\s*59,\s*59,\s*999\s*\)/],
  ]

  it("сканируем достаточно файлов, чтобы гейт не был пустым", () => {
    expect(files.length).toBeGreaterThan(30)
  })

  it("ручных границ в src/app нет", () => {
    const offenders: string[] = []
    for (const file of files) {
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (line.trimStart().startsWith("//") || line.trimStart().startsWith("*")) return
          for (const [label, pattern] of banned) {
            if (pattern.test(line)) {
              offenders.push(
                `${path.relative(process.cwd(), file)}:${index + 1} ${label} → ${line.trim()}`,
              )
            }
          }
        })
    }
    expect(offenders).toEqual([])
  })

  it("каждая страница с фильтром по дням зовёт общий счётчик границ", () => {
    const filterPages = files.filter((file) => /const \[dateFrom,/.test(readFileSync(file, "utf8")))
    // Три страницы были и до W4 — если появится четвёртая, гейт обязан её увидеть.
    expect(filterPages.length).toBeGreaterThanOrEqual(3)
    // W4: фильтр переехал на сервер, и граница суток теперь живёт в `localDayBounds`
    // (её забирает `createdAtWindow` в src/server/filters.ts). Разрешены ровно два
    // общих источника — `dayInRange` для клиентского среза и `localDayBounds` для
    // окна-запроса; `banned` выше не даёт заводить третий, ручной.
    const shared = /dayInRange\(|localDayBounds\(/
    const silent = filterPages
      .filter((file) => !shared.test(readFileSync(file, "utf8")))
      .map((file) => path.relative(process.cwd(), file))
    expect(silent).toEqual([])
  })
})
