import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { prisma } from "@/lib/prisma"
import { formatMonthLabel, isoDateOnly, monthKeyInZone, monthRange } from "@/lib/labels"
import { sumByCurrency, type MoneyWithCurrency } from "@/lib/currency"
import { makeCaller, resetDb, seedStages } from "../helpers"

beforeAll(async () => {
  await resetDb()
})

const originalTz = process.env.TZ
/** Пояс держится всё время ожидания — иначе проверка «зона не влияет» пуста. */
async function inZone<T>(tz: string, run: () => Promise<T>): Promise<T> {
  process.env.TZ = tz
  try {
    return await run()
  } finally {
    if (originalTz === undefined) delete process.env.TZ
    else process.env.TZ = originalTz
  }
}

afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ
  else process.env.TZ = originalTz
})

describe("analytics.getFunnel", () => {
  it("этапы по порядку с количеством сделок и цветом", async () => {
    const stages = await seedStages()
    const admin = makeCaller("ADMIN")
    await admin.deals.create({ title: "Сделка A" }) // этап по умолчанию — первый
    await admin.deals.create({ title: "Сделка B" })
    await admin.deals.create({ title: "Сделка C", stageId: stages[1].id })

    const funnel = await makeCaller("VIEWER").analytics.getFunnel()
    expect(funnel.map((f) => f.name)).toEqual([
      "Новая",
      "Переговоры",
      "Договор",
      "Выиграна",
      "Проиграна",
    ])
    expect(funnel[0].count).toBe(2)
    expect(funnel[1].count).toBe(1)
    expect(funnel[4].count).toBe(0)
    expect(funnel[0].color).toBe("#94a3b8")
  })
})

/**
 * Гейт W5: «Выручка по месяцам» обязана складывать деньги только внутри своей
 * валюты (закон V29 из src/lib/currency.ts) и резать месяцы по поясу ЗРИТЕЛЯ,
 * потому что карточка сделки печатает «Закрыта:» в локальной зоне
 * (deals/[id]/deal-detail.tsx → labels.formatDate). Раньше процедура одним
 * числом мешала рубли с долларами, ключ брала из UTC-среза метки времени, а
 * месяц без сделок исчезал с оси — линия тянула январь прямо в март.
 */
describe("analytics.getRevenueByMonth", () => {
  const caller = () => makeCaller("VIEWER")
  // Месячная ось чувствительна к любому лишнему WON-рекорду, а describe ниже
  // по файлу их создаёт молча — каждый тест стартует с пустой выручки.
  beforeEach(async () => {
    await prisma.deal.deleteMany({ where: { status: "WON" } })
  })

  it("валюты не смешиваются: USD 1200 и RUB 70 000 одного месяца — две линии", async () => {
    await prisma.deal.create({
      data: { title: "Рублёвая января", status: "WON", value: 70000, currency: "RUB", closedAt: new Date("2026-01-15T12:00:00Z") },
    })
    await prisma.deal.create({
      data: { title: "Долларовая января", status: "WON", value: 1200, currency: "usd", closedAt: new Date("2026-01-20T12:00:00Z") },
    })

    const res = await caller().analytics.getRevenueByMonth({ timeZone: "UTC" })
    expect(res.months.map((m) => m.key)).toEqual(["2026-01"])
    // Код из формы схлопнулся в верхний регистр и остался отдельной линией.
    expect(res.series.map((s) => s.currency)).toEqual(["RUB", "USD"])
    expect(res.series.find((s) => s.currency === "RUB")?.totals).toEqual([70000])
    expect(res.series.find((s) => s.currency === "USD")?.totals).toEqual([1200])
    // Ни одна точка не равна сумме чужих валют.
    expect(res.series.every((s) => s.totals.every((t) => t !== 71200))).toBe(true)
  })

  it("месяц берётся из пояса зрителя: 31.12 23:00Z в Москве уже январь", async () => {
    await prisma.deal.create({
      data: { title: "Граница года", status: "WON", value: 10, closedAt: new Date("2026-12-31T23:00:00Z") },
    })

    const moscow = await caller().analytics.getRevenueByMonth({ timeZone: "Europe/Moscow" })
    const utc = await caller().analytics.getRevenueByMonth({ timeZone: "UTC" })
    const newYork = await caller().analytics.getRevenueByMonth({ timeZone: "America/New_York" })

    // Экран сделки в Москве показывает «Закрыта: 01.01.2027» — график обязан
    // поставить деньги в тот же месяц.
    expect(moscow.months.map((m) => m.key)).toEqual(["2027-01"])
    expect(utc.months.map((m) => m.key)).toEqual(["2026-12"])
    expect(newYork.months.map((m) => m.key)).toEqual(["2026-12"])
    expect(moscow.series[0].totals).toEqual([10])
  })

  it("пустой месяц остаётся на оси нулём, а не исчезает", async () => {
    await prisma.deal.create({
      data: { title: "Январская", status: "WON", value: 100, closedAt: new Date("2026-01-10T12:00:00Z") },
    })
    await prisma.deal.create({
      data: { title: "Мартовская", status: "WON", value: 300, closedAt: new Date("2026-03-10T12:00:00Z") },
    })

    const res = await caller().analytics.getRevenueByMonth({ timeZone: "UTC" })
    expect(res.months.map((m) => m.key)).toEqual(["2026-01", "2026-02", "2026-03"])
    const rub = res.series.find((s) => s.currency === "RUB")
    expect(rub?.totals).toEqual([100, 0, 300])
    // У каждой линии ровно по точке на каждый месяц оси.
    expect(res.series.every((s) => s.totals.length === res.months.length)).toBe(true)
  })

  it("месяц подписан по-русски, а не сырым ключом «2026-12»", async () => {
    await prisma.deal.create({
      data: { title: "Декабрьская", status: "WON", value: 500, closedAt: new Date("2026-12-05T12:00:00Z") },
    })
    const res = await caller().analytics.getRevenueByMonth({ timeZone: "UTC" })
    expect(res.months).toEqual([{ key: "2026-12", label: "дек. 2026" }])
  })

  it("только WON с датой закрытия, порядок месяцев по возрастанию", async () => {
    await prisma.deal.create({
      data: { title: "Февраль", status: "WON", value: 50000, closedAt: new Date("2026-02-20T12:00:00Z") },
    })
    await prisma.deal.create({
      data: { title: "Декабрь", status: "WON", value: 25000, closedAt: new Date("2026-12-25T12:00:00Z") },
    })
    // Не должно попасть в выручку:
    await prisma.deal.create({ data: { title: "Открытая", status: "OPEN", value: 999999 } })
    await prisma.deal.create({ data: { title: "WON без даты закрытия", status: "WON", value: 777777 } })
    await prisma.deal.create({ data: { title: "Проигранная", status: "LOST", value: 888888, closedAt: new Date("2026-07-01T12:00:00Z") } })

    const res = await caller().analytics.getRevenueByMonth({ timeZone: "UTC" })
    expect(res.months.map((m) => m.key)).toEqual([
      "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07",
      "2026-08", "2026-09", "2026-10", "2026-11", "2026-12",
    ])
    const rub = res.series.find((s) => s.currency === "RUB")
    expect(rub?.totals).toEqual([50000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 25000])
    // ЛОСТ-сделка июля не родила валютную линию.
    expect(res.series.map((s) => s.currency)).toEqual(["RUB"])
  })

  it("битый часовой пояс отсекается до запроса к базе", async () => {
    for (const bad of ["Not/AZone", "", "  ", "Europe/Moscow Europe/Moscow".repeat(5)]) {
      await expect(
        caller().analytics.getRevenueByMonth({ timeZone: bad }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" })
    }
  })

  it("без пояса фолбэк — UTC, а не пояс процесса", async () => {
    await prisma.deal.create({
      data: { title: "Граница без пояса", status: "WON", value: 7, closedAt: new Date("2026-12-31T23:00:00Z") },
    })
    const fallback = await inZone("Europe/Moscow", () =>
      caller().analytics.getRevenueByMonth(),
    )
    // Сервер, живущий в UTC+3, не имеет права перекладывать сделку в январь:
    // пояс у зрителя может быть любым, поэтому молчание = UTC.
    expect(fallback.months.map((m) => m.key)).toEqual(["2026-12"])
  })

  it("нет закрытых сделок — пустой график, а не месяц с нулём", async () => {
    const empty = await caller().analytics.getRevenueByMonth({ timeZone: "UTC" })
    expect(empty).toEqual({ months: [], series: [] })
  })
})

describe("analytics.getTaskWidgets", () => {
  // Дата-онли колонки кладутся как полночь UTC (tasks.ts: new Date("ГГГГ-ММ-ДД")),
  // поэтому фикстуры — ровно они, а не «полдень локального дня».
  const DAY = "2026-12-05"
  const at = (day: string) => new Date(`${day}T00:00:00.000Z`)

  const openIn = (tz: string, today?: string) =>
    inZone(tz, () =>
      makeCaller("VIEWER").analytics.getTaskWidgets(today ? { today } : undefined),
    )

  it("корзины по дню клиента: активные статусы, DONE и задача без срока мимо", async () => {
    const deal = await prisma.deal.create({ data: { title: "Сделка задачи" } })
    await prisma.task.create({ data: { title: "Задача на сегодня", dueDate: at(DAY), status: "TODO", dealId: deal.id } })
    await prisma.task.create({ data: { title: "Просрочка", dueDate: at("2026-12-04"), status: "IN_PROGRESS" } })
    await prisma.task.create({ data: { title: "Завтрашняя", dueDate: at("2026-12-06"), status: "TODO" } })
    await prisma.task.create({
      data: { title: "Закрытая просрочка", dueDate: at("2026-12-04"), status: "DONE", completedAt: at("2026-12-04") },
    })
    await prisma.task.create({ data: { title: "Отменённая просрочка", dueDate: at("2026-12-04"), status: "CANCELLED" } })
    await prisma.task.create({ data: { title: "Без срока", status: "TODO" } })

    const res = await openIn("UTC", DAY)
    expect(res.todayTasks.map((t) => t.title)).toEqual(["Задача на сегодня"])
    expect(res.overdueTasks.map((t) => t.title)).toEqual(["Просрочка"])
    expect(res.todayTotal).toBe(1)
    expect(res.overdueTotal).toBe(1)
    // Ссылка виджета ведёт на сделку — deal.id обязан приехать.
    expect(res.todayTasks[0].deal?.id).toBe(deal.id)
  })

  it("день задаёт КЛИЕНТ: тот же запрос при today+1 гонит вчерашнюю задачу в просрочку", async () => {
    const next = await openIn("UTC", "2026-12-06")
    expect(next.todayTasks.map((t) => t.title)).toEqual(["Завтрашняя"])
    expect(next.overdueTasks.map((t) => t.title)).toEqual(["Просрочка", "Задача на сегодня"])
  })

  it("пояс процесса не влияет на корзины (регресс: граница считалась от локальной полуночи сервера)", async () => {
    const utc = await openIn("UTC", DAY)
    const newYork = await openIn("America/New_York", DAY)
    const kolkata = await openIn("Asia/Kolkata", DAY)
    expect(newYork.todayTasks.map((t) => t.id)).toEqual(utc.todayTasks.map((t) => t.id))
    expect(newYork.overdueTasks.map((t) => t.id)).toEqual(utc.overdueTasks.map((t) => t.id))
    expect(kolkata.todayTotal).toBe(utc.todayTotal)
    expect(kolkata.overdueTotal).toBe(utc.overdueTotal)
  })

  it("список ограничен на сервере, а недостающее видно по total", async () => {
    for (let i = 0; i < 7; i++) {
      await prisma.task.create({ data: { title: `Сегодняшняя ${i}`, dueDate: at(DAY), status: "TODO" } })
    }
    for (let i = 0; i < 3; i++) {
      await prisma.task.create({ data: { title: `Просроченная ${i}`, dueDate: at("2026-12-03"), status: "TODO" } })
    }
    const res = await openIn("UTC", DAY)
    expect(res.todayTasks).toHaveLength(5)
    expect(res.todayTotal).toBe(8) // 7 новых + «Задача на сегодня»
    expect(res.overdueTasks).toHaveLength(4) // в базе их ровно 4: «Просрочка» + 3 новых
    expect(res.overdueTotal).toBe(4)
  })

  it("без input фолбэк — канонический UTC-день, а не локальный", async () => {
    const utcToday = isoDateOnly(new Date())
    await prisma.task.create({ data: { title: "Сегодня по UTC", dueDate: at(utcToday), status: "TODO" } })
    const res = await openIn("America/New_York")
    expect(res.todayTasks.map((t) => t.title)).toContain("Сегодня по UTC")
  })

  it("не-день в input отсекается до запроса к базе", async () => {
    for (const bad of ["2026-12-05T12:00:00", "05.12.2026", "2026-02-30", "", "не-дата"]) {
      await expect(
        makeCaller("VIEWER").analytics.getTaskWidgets({ today: bad }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" })
    }
  })
})

describe("analytics.getSummary", () => {
  it("добавленные записи меняют ровно свои числа; totalValue округлён, DONE/CANCELLED не в openTasks", async () => {
    const caller = makeCaller("VIEWER")
    const before = await caller.analytics.getSummary()

    const carrier = await prisma.deal.create({ data: { title: "Носитель проекта" } })
    const carrierPlanned = await prisma.deal.create({ data: { title: "Носитель проекта (план)" } })
    await prisma.deal.create({ data: { title: "Сводка-1", value: 100000 } })
    await prisma.deal.create({ data: { title: "Сводка-2", value: 0.1 } })
    await prisma.deal.create({ data: { title: "Сводка-3", value: 0.2 } })
    await prisma.task.create({ data: { title: "Открытая задача", status: "IN_PROGRESS" } })
    await prisma.task.create({ data: { title: "Готовая задача", status: "DONE" } })
    await prisma.task.create({ data: { title: "Отменённая задача", status: "CANCELLED" } })
    await prisma.contact.create({ data: { firstName: "Сводный" } })
    await prisma.project.create({ data: { name: "Проект в работе", status: "IN_PROGRESS", dealId: carrier.id } })
    // dealId проекта уникален (1:1) — второй проект требует свою сделку-носитель.
    await prisma.project.create({ data: { name: "Проект в планировании", status: "PLANNING", dealId: carrierPlanned.id } })

    const after = await caller.analytics.getSummary()

    expect(after.totalDeals).toBe(before.totalDeals + 5) // 3 сводки + 2 носителя
    // Decimal-sum в Prisma точен (0.1 + 0.2 = 0.3), сумма приведена к копейкам.
    const rubBefore = before.valueByCurrency.find((v) => v.currency === "RUB")?.total ?? 0
    const rubAfter = after.valueByCurrency.find((v) => v.currency === "RUB")?.total ?? 0
    expect(rubAfter).toBeCloseTo(rubBefore + 100000.3, 10)
    expect(after.openTasks).toBe(before.openTasks + 1) // DONE и CANCELLED не считаются
    expect(after.totalContacts).toBe(before.totalContacts + 1)
    expect(after.activeProjects).toBe(before.activeProjects + 1) // PLANNING не считается
  })

  it("суммы группируются по валютам — USD не смешивается с RUB", async () => {
    const caller = makeCaller("VIEWER")
    const before = await caller.analytics.getSummary()
    const usdBefore = before.valueByCurrency.find((v) => v.currency === "USD")?.total ?? 0

    await prisma.deal.create({ data: { title: "Долларовая-1", value: 1200, currency: "USD" } })
    await prisma.deal.create({ data: { title: "Долларовая-2", value: 0.5, currency: "usd" } })
    await prisma.deal.create({ data: { title: "Рублёвая", value: 70000, currency: "RUB" } })

    const after = await caller.analytics.getSummary()
    const usdAfter = after.valueByCurrency.find((v) => v.currency === "USD")?.total ?? 0
    const rubAfter = after.valueByCurrency.find((v) => v.currency === "RUB")?.total ?? 0
    const rubBefore = before.valueByCurrency.find((v) => v.currency === "RUB")?.total ?? 0

    // Строчный код схлопнулся в USD и не влил 1200.5 в рублёвую сумму.
    expect(usdAfter).toBeCloseTo(usdBefore + 1200.5, 10)
    expect(rubAfter).toBeCloseTo(rubBefore + 70000, 10)
  })

  it("пустая база даёт нули и 0 суммы", async () => {
    // Тест назывался «пустая база», но пустой базы не делал: мусор,
    // насозданный файлом, оставлял `rub >= 0` истинным на любой сумме, включая
    // смешанную по валютам. Здесь база очищается по-настоящему.
    await resetDb()
    const summary = await makeCaller("VIEWER").analytics.getSummary()
    expect(Object.keys(summary).sort()).toEqual([
      "activeProjects",
      "openTasks",
      "totalContacts",
      "totalDeals",
      "valueByCurrency",
    ])
    expect(summary).toEqual({
      totalDeals: 0,
      totalContacts: 0,
      openTasks: 0,
      activeProjects: 0,
      valueByCurrency: [],
    })
  })
})

/**
 * P2.1: новый агрегат обязан совпадать со старым алгоритмом «в память»
 * на тех же данных. Эталон ниже — копия прежней реализации getRevenueByMonth;
 * если поведение разойдётся на границе месяца, DST или валюте, тест покажет
 * это до мержа.
 */
function referenceRevenue(
  deals: Array<{ value: unknown; currency: string; closedAt: Date | null }>,
  zone: string,
) {
  const buckets = new Map<string, MoneyWithCurrency[]>()
  for (const deal of deals) {
    if (!deal.closedAt) continue
    const key = monthKeyInZone(deal.closedAt, zone)
    if (!key) continue
    const item = { amount: Number(deal.value ?? 0), currency: deal.currency }
    const bucket = buckets.get(key)
    if (bucket) bucket.push(item)
    else buckets.set(key, [item])
  }
  const present = [...buckets.keys()].sort((a, b) => a.localeCompare(b))
  if (present.length === 0) return { months: [], series: [] }
  const filled = monthRange(present[0], present[present.length - 1])
  const axis = filled.length > 0 ? filled : present
  const perMonth = new Map(
    axis.map((key) => [
      key,
      new Map(sumByCurrency(buckets.get(key) ?? []).map((row) => [row.currency, row.total] as const)),
    ]),
  )
  const currencies = sumByCurrency([...buckets.values()].flat()).map((row) => row.currency)
  return {
    months: axis.map((key) => ({ key, label: formatMonthLabel(key) })),
    series: currencies.map((currency) => ({
      currency,
      totals: axis.map((key) => perMonth.get(key)?.get(currency) ?? 0),
    })),
  }
}

describe("analytics.getRevenueByMonth: агрегат равен прежнему алгоритму (P2.1)", () => {
  // Детерминированный генератор: фиксированное зерно, чтобы падение
  // воспроизводилось без сохранения набора в фикстуру.
  function lcg(seed: number) {
    let state = seed
    return () => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
      return state / 2_147_483_648
    }
  }

  it("на сгенерированных данных совпадает в пяти поясах", async () => {
    await prisma.deal.deleteMany({ where: { status: "WON" } })
    const random = lcg(42)
    const base = Date.UTC(2025, 0, 1)
    const span = Date.UTC(2028, 0, 1) - base
    const currencies = ["RUB", "usd", "EUR"]
    // Граничные мгновения, которые случайное зерно может не задеть.
    const edges = [
      "2025-12-31T23:00:00Z", // Москва: уже январь 2026
      "2026-03-08T07:00:00Z", // день перехода DST в США
      "2026-11-01T04:30:00Z", // обратный переход
    ]
    for (const [index, closedAt] of edges.entries()) {
      await prisma.deal.create({
        data: {
          title: `Граница ${index}`,
          status: "WON",
          value: 1000 + index,
          currency: currencies[index % currencies.length],
          closedAt: new Date(closedAt),
        },
      })
    }
    for (let index = 0; index < 40; index++) {
      await prisma.deal.create({
        data: {
          title: `Сделка ${index}`,
          status: "WON",
          value: Math.round(random() * 100_000) / 100,
          currency: currencies[Math.floor(random() * currencies.length)],
          closedAt: new Date(base + Math.floor(random() * span)),
        },
      })
    }
    // Мусор, который не должен попасть на график.
    await prisma.deal.create({ data: { title: "Открытая", status: "OPEN", value: 999 } })
    await prisma.deal.create({ data: { title: "Проигранная", status: "LOST", value: 888 } })
    await prisma.deal.create({ data: { title: "WON без даты", status: "WON", value: 777 } })

    const rows = await prisma.deal.findMany({
      where: { status: "WON", closedAt: { not: null } },
      select: { value: true, currency: true, closedAt: true },
    })
    for (const zone of ["UTC", "Europe/Moscow", "America/New_York", "Asia/Kolkata", "Pacific/Kiritimati"]) {
      const actual = await makeCaller("VIEWER").analytics.getRevenueByMonth({ timeZone: zone })
      expect(actual, zone).toEqual(referenceRevenue(rows, zone))
    }
  })

  it("обычный путь не читает сделки построчно", async () => {
    await prisma.deal.deleteMany({ where: { status: "WON" } })
    await prisma.deal.create({
      data: { title: "Одна", status: "WON", value: 100, closedAt: new Date("2026-05-05T10:00:00Z") },
    })
    const spy = vi.spyOn(prisma.deal, "findMany")
    try {
      const res = await makeCaller("VIEWER").analytics.getRevenueByMonth({ timeZone: "UTC" })
      expect(res.series[0].totals).toEqual([100])
      // Память ограничена числом месяцев: строки сделок в JS не попадают.
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })
})
