import { z } from "zod"
import { Prisma, TaskStatus } from "@/generated/prisma/client"
import { router, authedProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import { sumByCurrency } from "@/lib/currency"
import {
  formatMonthLabel,
  isoDateOnly,
  monthKeyInZone,
  monthRange,
  monthStartInZone,
} from "@/lib/labels"
import { isoDaySchema, timeZoneSchema } from "../validation"
import { LIST_PAGE_MAX } from "@/lib/list-limits"

/** Строк в виджете дашборда — столько же показывает клиент (W3). */
const WIDGET_LIMIT = 5

/** Живые статусы задачи: на текущем перечислении — тот же круг, что `notIn: [DONE, CANCELLED]` в getSummary. */
const OPEN_TASK_STATUSES: TaskStatus[] = [TaskStatus.TODO, TaskStatus.IN_PROGRESS, TaskStatus.REVIEW]

/** Закрытые для выручки сделки: только они попадают на график. */
const WON_CLOSED = { status: "WON" as const, closedAt: { not: null } }

/** Следующий месяц «ГГГГ-ММ»: границы окна всегда идут парой. */
function nextMonth(key: string): string {
  const [year, month] = key.split("-").map(Number)
  return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, "0")}`
}

export const analyticsRouter = router({
  /**
   * Сводка дашборда (V27 «Ресурсы»): 5 чисел одним запросом.
   * Раньше клиент тянул deals.getAll (полные связи: owner, tasks+assignee,
   * activities, project) + tasks.getAll + contacts.getAll + projects.getAll —
   * четыре тяжёлых выборки только ради count/суммы. Здесь — count/aggregate,
   * никаких связей. Новые виджеты дашборда — так же: аналитические запросы, не getAll.
   *
   * V29 «Валюты»: сумма по сделкам группируется ПО ВАЛЮТАМ (groupBy) —
   * рубли и доллары не складываются в одно число.
   */
  getSummary: authedProcedure.query(async () => {
    const [totalDeals, byCurrency, openTasks, totalContacts, activeProjects] = await Promise.all([
      prisma.deal.count(),
      prisma.deal.groupBy({ by: ["currency"], _sum: { value: true } }),
      prisma.task.count({ where: { status: { notIn: ["DONE", "CANCELLED"] } } }),
      prisma.contact.count(),
      prisma.project.count({ where: { status: "IN_PROGRESS" } }),
    ])
    return {
      totalDeals,
      valueByCurrency: sumByCurrency(
        byCurrency.map((row) => ({
          amount: Number(row._sum.value ?? 0),
          currency: row.currency,
        }))
      ),
      openTasks,
      totalContacts,
      activeProjects,
    }
  }),

  getFunnel: authedProcedure.query(async () => {
    const stages = await prisma.pipelineStage.findMany({
      include: { _count: { select: { deals: true } } },
      orderBy: { order: "asc" },
    })
    return stages.map((s) => ({ name: s.name, count: s._count.deals, color: s.color }))
  }),

  /**
   * Выручка по месяцам — двумя слоями сразу:
   *
   * 1. Валюты не смешиваются (закон V29 из src/lib/currency.ts): раньше
   *    `value` разных валют складывались в одно число, и Tooltip показывал
   *    «71 200 ₽» там, где в базе 70 000 ₽ и 1 200 $ (поймано гейтом W5).
   * 2. Месяц берётся из пояса ЗРИТЕЛЯ, а не из UTC-среза метки времени:
   *    карточка сделки печатает «Закрыта:» локальной датой браузера
   *    (deal-detail.tsx → formatDate), поэтому сделка 31.12 23:00Z в Москве
   *    принадлежит январю, а не декабрю.
   *
   * Месяцы внутри диапазона заполняются нулями — иначе линия тянет январь
   * прямо в март, и пустой месяц становится невидимым.
   *
   * Строки не читаются в память: ось ограничена `_min/_max` по индексу
   * `[status, closedAt]`, а сумма каждого месячного окна считается `groupBy`
   * в SQLite. Окно `[начало месяца, начало следующего)` строится в поясе
   * зрителя (labels.monthStartInZone), поэтому DST и смещения не влияют
   * на принадлежность сделки месяцу.
   */
  getRevenueByMonth: authedProcedure
    .input(z.object({ timeZone: timeZoneSchema }).optional())
    .query(async ({ input }) => {
      const zone = input?.timeZone ?? "UTC"
      const span = await prisma.deal.aggregate({
        where: WON_CLOSED,
        _min: { closedAt: true },
        _max: { closedAt: true },
      })
      const first = span._min.closedAt ? monthKeyInZone(span._min.closedAt, zone) : ""
      const last = span._max.closedAt ? monthKeyInZone(span._max.closedAt, zone) : ""
      if (!first || !last) return { months: [], series: [] }

      let axis = monthRange(first, last)
      if (axis.length === 0) {
        // Потолок оси (240 месяцев) превышен: прежнее поведение показывало
        // только реально занятые месяцы. Их имена ищутся страницами по
        // closedAt — память ограничена страницей, а не числом сделок.
        const present = new Set<string>()
        for (let skip = 0; ; skip += LIST_PAGE_MAX) {
          const page = await prisma.deal.findMany({
            where: WON_CLOSED,
            select: { closedAt: true },
            orderBy: { closedAt: "asc" },
            take: LIST_PAGE_MAX,
            skip,
          })
          for (const row of page) {
            if (row.closedAt) present.add(monthKeyInZone(row.closedAt, zone))
          }
          if (page.length < LIST_PAGE_MAX) break
        }
        axis = [...present].sort((a, b) => a.localeCompare(b))
        if (axis.length === 0) return { months: [], series: [] }
      }

      const perMonth = new Map<string, Map<string, number>>()
      const totals = new Map<string, number>()
      const bounds = axis.flatMap((key) => {
        const start = monthStartInZone(key, zone)
        const end = monthStartInZone(nextMonth(key), zone)
        return start && end ? [{ key, start, end }] : []
      })
      if (bounds.length === 0) return { months: [], series: [] }
      /**
       * Один агрегат на все месяцы: границы окна приходят значениями CTE,
       * суммы считает SQLite. `value * 1.0` обязателен: value хранится то
       * целым, то дробным числом, а адаптер обрезает смешанную колонку SUM
       * до целого (замерено: 806.91 возвращалось как 806). Умножение делает
       * каждую строку REAL, и сумма больше не теряет копейки.
       */
      const rows = await prisma.$queryRaw<Array<{ month: string; currency: string; total: number }>>`
        WITH bounds(month, start_at, end_at) AS (VALUES ${Prisma.join(
          bounds.map((b) => Prisma.sql`(${b.key}, ${b.start}, ${b.end})`)
        )})
        SELECT b.month AS month, d.currency AS currency, SUM(d.value * 1.0) AS total
        FROM Deal d
        JOIN bounds b ON d.closedAt >= b.start_at AND d.closedAt < b.end_at
        WHERE d.status = 'WON' AND d.closedAt IS NOT NULL
        GROUP BY b.month, d.currency
      `
      const rawByMonth = new Map<string, { amount: number; currency: string }[]>()
      for (const row of rows) {
        const bucket = rawByMonth.get(row.month) ?? []
        bucket.push({ amount: row.total, currency: row.currency })
        rawByMonth.set(row.month, bucket)
      }
      for (const key of axis) {
        const normalized = sumByCurrency(rawByMonth.get(key) ?? [])
        perMonth.set(key, new Map(normalized.map((row) => [row.currency, row.total] as const)))
        for (const row of normalized) totals.set(row.currency, (totals.get(row.currency) ?? 0) + row.total)
      }
      // Порядок линий — как в сводке: по убыванию суммы, при равенстве по коду.
      const currencies = [...totals.entries()]
        .map(([currency, total]) => ({ currency, total }))
        .sort((a, b) => b.total - a.total || a.currency.localeCompare(b.currency))
        .map((row) => row.currency)
      return {
        months: axis.map((key) => ({ key, label: formatMonthLabel(key) })),
        series: currencies.map((currency) => ({
          currency,
          totals: axis.map((key) => perMonth.get(key)?.get(currency) ?? 0),
        })),
      }
    }),

  getTaskWidgets: authedProcedure
    .input(z.object({ today: isoDaySchema }).optional())
    .query(async ({ input }) => {
      /**
       * Граница «сегодня» берётся из дня КЛИЕНТА, а не из локальной полуночи
       * сервера: на сервере западнее UTC сегодняшняя задача (канонический
       * UTC-мгновенный полдень её дня) уже наступила и уезжала в «просрочено».
       * Окно — ровно канонический день: [день 00:00Z, день+1 00:00Z), т.е. те
       * же сутки, что показывает экран и CSV (labels.isoDateOnly).
       *
       * Список ограничивается на сервере (take) и сопровождается total:
       * иначе карточка молча показывала 5 из N, а полная выборка открытых
       * задач с связями уходила на клиент ради пяти строк.
       */
      const day = input?.today ?? isoDateOnly(new Date())
      const start = new Date(`${day}T00:00:00.000Z`)
      const end = new Date(start.getTime() + 86_400_000)
      const open = { status: { in: OPEN_TASK_STATUSES } }
      const todayWhere = { ...open, dueDate: { gte: start, lt: end } }
      const overdueWhere = { ...open, dueDate: { lt: start } }
      // Карточке нужны заголовок, статус и ссылка на сделку — не весь объект.
      const shape = {
        orderBy: { dueDate: "asc" as const },
        take: WIDGET_LIMIT,
        include: { deal: { select: { id: true } } },
      }
      const [todayTasks, overdueTasks, todayTotal, overdueTotal] = await prisma.$transaction([
        prisma.task.findMany({ where: todayWhere, ...shape }),
        prisma.task.findMany({ where: overdueWhere, ...shape }),
        prisma.task.count({ where: todayWhere }),
        prisma.task.count({ where: overdueWhere }),
      ])
      return { todayTasks, overdueTasks, todayTotal, overdueTotal }
    }),
})
