import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { prisma } from "@/lib/prisma"
import { makeCaller, resetDb, seedStages } from "../helpers"
import { dayInRange, isoDateOnly, isoLocalDay, localDayBounds } from "@/lib/labels"
import { parseCsvLines } from "@/lib/csv"
import { CustomEntityType } from "@/generated/prisma/client"

/**
 * Гейт W4.2: серверный `where` обязан отдавать ровно тот набор строк, который
 * раньше вырезал `useMemo` на странице. Эквивалентность проверяется на всём
 * датасете и на четырёх поясах, а не на одном примере: перенос фильтра на
 * сервер тем и опасен, что сервер не знает пояса зрителя.
 *
 * Мутация M36 — убрать `withCustomFieldColumns` из любой выгрузки: краснеет
 * тест «кастомное поле едет в CSV». Заменить `lt` на `lte` в `createdAtWindow`:
 * краснеет полуночный край окна. Заменить `!== undefined` на правдивость в
 * `valueWindow`: краснеет нулевая сумма.
 */

const caller = makeCaller("ADMIN")
const originalTz = process.env.TZ

function inZone<T>(tz: string, run: () => T): T {
  process.env.TZ = tz
  return run()
}

afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ
  else process.env.TZ = originalTz
})

beforeAll(async () => {
  await resetDb()
  await seedStages()
})

describe("окно по суткам создания совпадает с экраном на любом поясе", () => {
  const zones = ["UTC", "Europe/Moscow", "America/New_York", "Asia/Kolkata"]

  for (const zone of zones) {
    it(`${zone}: серверные границы = клиентский календарный день`, async () => {
      await inZone(zone, async () => {
        const stage = await prisma.pipelineStage.findFirstOrThrow({ orderBy: { order: "asc" } })
        // Настенное время зоны: именно его печатает колонка «Создана».
        const instants = [
          new Date(2026, 10, 29, 0, 0, 0, 0),
          new Date(2026, 10, 29, 12, 30, 0, 0),
          new Date(2026, 10, 29, 23, 59, 59, 999),
          // Полуночный край следующих суток — в окно 29-го попасть не должен.
          new Date(2026, 10, 30, 0, 0, 0, 0),
        ]
        const created = []
        for (const [index, at] of instants.entries()) {
          created.push(
            await prisma.deal.create({
              data: { title: `${zone} край ${index}`, stageId: stage.id, createdAt: at },
            }),
          )
        }

        const bounds = localDayBounds("2026-11-29", "2026-11-29")
        const page = await caller.deals.getAll({ ...bounds, take: 100 })
        const mine = page.items.filter((deal) => deal.title.startsWith(`${zone} край`))
        const expected = created
          .filter((deal) => dayInRange(isoLocalDay(deal.createdAt), "2026-11-29", "2026-11-29"))
          .map((deal) => deal.id)
          .sort()

        expect(mine.map((deal) => deal.id).sort()).toEqual(expected)
        expect(mine).toHaveLength(3)
        expect(mine.some((deal) => deal.id === created[3].id)).toBe(false)
        expect(page.total).toBeGreaterThanOrEqual(3)
      })
    })
  }

  it("нижней границы нет — окно открыто слева", async () => {
    const bounds = localDayBounds("", "2026-11-29")
    expect(bounds.createdGte).toBeUndefined()
    const page = await caller.deals.getAll({ ...bounds, take: 100 })
    expect(page.items.every((deal) => isoLocalDay(deal.createdAt) <= "2026-11-29")).toBe(true)
  })
})

describe("окно по сумме: ноль — сумма, а не «фильтра нет»", () => {
  // Отдельные сутки, чтобы `total` считался по своей выборке, а не по всем
  // сделкам файла: без изоляции число соврало бы при любом порядке тестов.
  const october = { createdGte: "2026-10-05T00:00:00", createdLt: "2026-10-06T00:00:00" }
  let zeroId = ""

  beforeAll(async () => {
    const stage = await prisma.pipelineStage.findFirstOrThrow({ orderBy: { order: "asc" } })
    const at = (hour: number) => new Date(2026, 9, 5, hour, 0, 0, 0)
    const zero = await prisma.deal.create({
      data: { title: "Бесплатная консультация", stageId: stage.id, value: 0, createdAt: at(9) },
    })
    await prisma.deal.create({ data: { title: "Логотип", stageId: stage.id, value: 40000, createdAt: at(10) } })
    await prisma.deal.create({ data: { title: "Сайт", stageId: stage.id, value: 250000, createdAt: at(11) } })
    zeroId = zero.id
  })

  it("amountGte = 0 оставляет нулевую сделку", async () => {
    const page = await caller.deals.getAll({ ...october, amountGte: 0, take: 100 })
    expect(page.total).toBe(3)
    expect(page.items.map((deal) => deal.id)).toContain(zeroId)
  })

  it("нижняя и верхняя границы включительны", async () => {
    const mid = await caller.deals.getAll({ ...october, amountGte: 40000, amountLte: 40000 })
    expect(mid.items.map((deal) => deal.title)).toEqual(["Логотип"])
    const up = await caller.deals.getAll({ ...october, amountGte: 40000 })
    expect(up.total).toBe(2)
    const down = await caller.deals.getAll({ ...october, amountLte: 40000 })
    expect(down.total).toBe(2)
  })

  it("отрицательная граница отклоняется", async () => {
    await expect(caller.deals.getAll({ amountGte: -1 })).rejects.toMatchObject({ code: "BAD_REQUEST" })
  })
})

describe("поиск: формы регистра вместо ASCII-LIKE", () => {
  beforeAll(async () => {
    await prisma.company.create({ data: { name: "Ромашка групп", email: "a@romashka.example" } })
    await prisma.company.create({ data: { name: "РОМАШКА ТРЕЙД", email: "b@other.example" } })
    await prisma.company.create({ data: { name: "ромашка студио", email: "c@other.example" } })
    await prisma.company.create({ data: { name: "Лютики", email: "romashka@example.com" } })
    await prisma.company.create({ data: { name: "Роман", email: "d@other.example" } })
  })

  it("нижний регистр запроса находит все три чистые формы", async () => {
    const page = await caller.companies.getAll({ search: "ромашка" })
    // Сортировка с обеих сторон: без `.sort()` сравнение зависело бы от порядка
    // строк в SQLite, а не от того, нашёл ли фильтр нужные компании.
    expect([...page.items.map((company) => company.name)].sort()).toEqual(
      ["РОМАШКА ТРЕЙД", "ромашка студио", "Ромашка групп"].sort(),
    )
    expect(page.total).toBe(3)
  })

  it("запрос в верхнем регистре находит те же строки", async () => {
    const page = await caller.companies.getAll({ search: "РОМАШКА" })
    expect(page.total).toBe(3)
  })

  it("email тоже участвует в поиске", async () => {
    const page = await caller.companies.getAll({ search: "romashka@example.com" })
    expect(page.items.map((company) => company.name)).toEqual(["Лютики"])
  })

  it("остаточная дыра: смешанный регистр не находит ни одна форма", async () => {
    // SQLite складывает регистр только в ASCII, а сервер подставляет четыре
    // формы целиком. «рОМашка» не совпадает ни с одной — задокументировано в
    // PROMPT.md §3, а не спрятано под «поиск работает».
    await prisma.company.create({ data: { name: "рОМашка смешанная" } })
    const page = await caller.companies.getAll({ search: "ромашка" })
    expect(page.items.some((company) => company.name === "рОМашка смешанная")).toBe(false)
  })

  it("пустой запрос не фильтрует, длинный — отклоняется", async () => {
    // Инвариант, а не литерал: число компаний в этой таблице меняют соседи по
    // файлу (`рОМашка смешанная` создаётся выше), и любая константа здесь
    // покраснела бы из-за порядка тестов, а не из-за фильтра.
    const all = await caller.companies.getAll()
    expect((await caller.companies.getAll({ search: "   " })).total).toBe(all.total)
    expect((await caller.companies.getAll({ search: "" })).total).toBe(all.total)
    await expect(caller.companies.getAll({ search: "а".repeat(201) })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    })
  })
})

describe("date-only колонки режутся по UTC, а не по поясу зрителя", () => {
  let nullDueId = ""

  beforeAll(async () => {
    const stage = await prisma.pipelineStage.findFirstOrThrow({ orderBy: { order: "asc" } })
    const deal = await prisma.deal.create({ data: { title: "Проект", stageId: stage.id } })
    await prisma.task.create({
      data: { title: "Ровно полночь", dealId: deal.id, dueDate: new Date("2026-12-01T00:00:00.000Z") },
    })
    await prisma.task.create({
      data: { title: "Конец суток", dealId: deal.id, dueDate: new Date("2026-12-01T23:30:00.000Z") },
    })
    await prisma.task.create({
      data: { title: "Уже завтра", dealId: deal.id, dueDate: new Date("2026-12-02T00:00:00.000Z") },
    })
    const without = await prisma.task.create({ data: { title: "Без срока", dealId: deal.id } })
    nullDueId = without.id
  })

  it("окно 01.12 берёт обе строки дня и не берёт пустой срок", async () => {
    const page = await caller.tasks.getAll({ dueFrom: "2026-12-01", dueTo: "2026-12-01" })
    expect(page.items.map((task) => task.title).sort()).toEqual(["Конец суток", "Ровно полночь"])
    expect(page.items.map((task) => task.id)).not.toContain(nullDueId)
    expect(page.total).toBe(2)
  })

  it("день в ответе совпадает с isoDateOnly — тем же, что печатает колонка", async () => {
    const page = await caller.tasks.getAll({ dueFrom: "2026-12-01", dueTo: "2026-12-02" })
    // Точный набор дней вместо `>=`/`<=` по строкам: сравнение строк vitest
    // отвергает, а числовое сравнение дат спрятало бы лишний день в ответе.
    expect(page.items.map((task) => isoDateOnly(task.dueDate)).sort()).toEqual([
      "2026-12-01",
      "2026-12-01",
      "2026-12-02",
    ])
    expect(page.total).toBe(3)
  })

  it("несуществующий день отклоняется, а не съезжает на март", async () => {
    await expect(caller.tasks.getAll({ dueFrom: "2026-02-30" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    })
  })
})

describe("выгрузка = список, а не экран", () => {
  let exportedCreatedAt = new Date(0)

  beforeAll(async () => {
    const stage = await prisma.pipelineStage.findFirstOrThrow({ orderBy: { order: "asc" } })
    const field = await prisma.customField.create({
      data: { entityType: CustomEntityType.DEAL, label: "Бюджет", type: "TEXT", order: 1 },
    })
    const poisoned = await prisma.deal.create({
      data: {
        title: '=HYPERLINK("https://example.com","клик")',
        stageId: stage.id,
        value: 12345.678,
        createdAt: new Date(2026, 10, 29, 9, 0, 0, 0),
      },
    })
    await prisma.dealFieldValue.create({ data: { dealId: poisoned.id, fieldId: field.id, value: "=SUM(A1:A9)" } })
    await prisma.deal.create({
      data: { title: "Обычная сделка", stageId: stage.id, createdAt: new Date(2026, 10, 29, 18, 0, 0, 0) },
    })
    await prisma.deal.create({
      data: { title: "Другой день", stageId: stage.id, createdAt: new Date(2026, 10, 30, 9, 0, 0, 0) },
    })
    exportedCreatedAt = poisoned.createdAt
  })

  it("строки экспорта = total списка по тому же фильтру", async () => {
    const bounds = localDayBounds("2026-11-29", "2026-11-29")
    const list = await caller.deals.getAll(bounds)
    const file = await caller.deals.exportCsv({ ...bounds, timeZone: "UTC" })
    expect(file.rowCount).toBe(list.total)
    expect(file.total).toBe(list.total)
    expect(file.truncated).toBe(false)
    expect(file.maxRows).toBeGreaterThan(file.rowCount)
    const rows = parseCsvLines(file.csv)
    // +1 строка заголовка; содержимое обязано идти в том же порядке, что список.
    expect(rows).toHaveLength(file.rowCount + 1)
  })

  it("кастомное поле едет в CSV колонкой и экранируется как формула", async () => {
    const file = await caller.deals.exportCsv({ timeZone: "UTC" })
    const rows = parseCsvLines(file.csv)
    const header = rows[0]
    expect(header).toContain("Бюджет")
    const column = header.indexOf("Бюджет")
    // Ищем по подстроке, а не по точному совпадению: первая же ячейка обязана
    // прийти с префиксом `'`, и сравнение «как в базе» нашло бы не ту строку, а
    // ничего. Настоящая проверка экранирования — ниже, через toBe.
    const row = rows.find((cells) => (cells[0] ?? "").includes("HYPERLINK"))
    expect(row, "сделка с формулой в названии пропала из выгрузки").toBeDefined()
    // И заголовок, и значение начинаются с `=` — обе ячейки обязаны получить
    // префикс `'` (CWE-1236), иначе Excel исполнит формулу при открытии.
    expect(row?.[column]).toBe("'=SUM(A1:A9)")
    expect(row?.[0]).toBe("'=HYPERLINK(\"https://example.com\",\"клик\")")
  })

  it("колонка «Создана» печатает тот же день, что экран в поясе зрителя", async () => {
    const file = await caller.deals.exportCsv({ timeZone: "UTC" })
    const rows = parseCsvLines(file.csv)
    const dayColumn = rows[0].indexOf("Создана")
    expect(dayColumn).toBeGreaterThan(-1)
    const row = rows.find((cells) => (cells[0] ?? "").includes("HYPERLINK"))
    expect(row, "сделка исчезла из выгрузки").toBeDefined()
    for (const zone of ["UTC", "Europe/Moscow", "America/Anchorage"]) {
      // Две независимые реализации одного дня: Intl в поясе запроса (сервер) и
      // getters процесса (экран). `inZone` делает пояс процесса тем же самым.
      const expected = inZone(zone, () => isoLocalDay(exportedCreatedAt))
      const zoned = await caller.deals.exportCsv({ timeZone: zone })
      const zRow = parseCsvLines(zoned.csv).find((cells) => (cells[0] ?? "").includes("HYPERLINK"))
      expect(zRow?.[dayColumn], zone).toBe(expected)
    }
  })

  it("поиск находит старую запись за первой страницей по каждому типу", async () => {
    const old = new Date("2000-01-01T00:00:00Z")
    const company = await prisma.company.create({ data: { name: "Архивный маяк", createdAt: old } })
    const contact = await prisma.contact.create({ data: { firstName: "Сергей", lastName: "Архивныймаяк", createdAt: old } })
    const deal = await prisma.deal.create({ data: { title: "Архивная редкая сделка", createdAt: old, companyId: company.id } })
    const invoice = await prisma.invoice.create({ data: { number: "INV-ARCHIVE-RARE", createdAt: old, companyId: company.id } })
    await prisma.company.createMany({ data: Array.from({ length: 201 }, (_, i) => ({ name: `Недавняя компания ${i}` })) })
    await prisma.contact.createMany({ data: Array.from({ length: 201 }, (_, i) => ({ firstName: `Контакт ${i}` })) })
    await prisma.deal.createMany({ data: Array.from({ length: 201 }, (_, i) => ({ title: `Недавняя сделка ${i}` })) })
    await prisma.invoice.createMany({ data: Array.from({ length: 201 }, (_, i) => ({ number: `SEARCH-NEW-${i}` })) })
    const cases = [
      ["companies", "Архивный маяк", company.id],
      ["contacts", "Сергей Архивныймаяк", contact.id],
      ["deals", "Архивная редкая", deal.id],
      ["invoices", "INV-ARCHIVE-RARE", invoice.id],
    ] as const
    for (const [kind, search, id] of cases) {
      const first = await caller[kind].getAll({ take: 200 })
      expect(first.items.some((item) => item.id === id), kind).toBe(false)
      const found = await caller[kind].getAll({ search, take: 20 })
      expect(found.items.map((item) => item.id), kind).toEqual([id])
      expect(found.total).toBe(1)
    }
    expect((await caller.deals.getAll({ search: company.name, take: 20 })).items.map((item) => item.id)).toEqual([deal.id])
    expect((await caller.invoices.getAll({ search: company.name, take: 20 })).items.map((item) => item.id)).toEqual([invoice.id])
  })

  it("VIEWER получает выгрузку, ANON — нет", async () => {
    const viewer = makeCaller("VIEWER")
    expect((await viewer.companies.exportCsv()).rowCount).toBeGreaterThanOrEqual(0)
    await expect(makeCaller("ANON").deals.exportCsv()).rejects.toMatchObject({ code: "UNAUTHORIZED" })
  })
})
