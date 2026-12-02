import { z } from "zod"
import { TaskStatus } from "@/generated/prisma/client"
import { router, authedProcedure } from "../trpc"
import { prisma } from "@/lib/prisma"
import { sumByCurrency, type MoneyWithCurrency } from "@/lib/currency"
import { formatMonthLabel, isoDateOnly, monthKeyInZone, monthRange } from "@/lib/labels"
import { isoDaySchema, timeZoneSchema } from "../validation"

/** Строк в виджете дашборда — столько же показывает клиент (W3). */
const WIDGET_LIMIT = 5

/** Живые статусы задачи: на текущем перечислении — тот же круг, что `notIn: [DONE, CANCELLED]` в getSummary. */
const OPEN_TASK_STATUSES: TaskStatus[] = [TaskStatus.TODO, TaskStatus.IN_PROGRESS, TaskStatus.REVIEW]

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
   */
  getRevenueByMonth: authedProcedure
    .input(z.object({ timeZone: timeZoneSchema }).optional())
    .query(async ({ input }) => {
      const zone = input?.timeZone ?? "UTC"
      const deals = await prisma.deal.findMany({
        where: { status: "WON", closedAt: { not: null } },
        select: { value: true, currency: true, closedAt: true },
      })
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
      const perMonth = new Map<string, Map<string, number>>(
        axis.map((key) => [
          key,
          new Map<string, number>(
            sumByCurrency(buckets.get(key) ?? []).map((row) => [row.currency, row.total] as const)
          ),
        ] as const)
      )
      // Порядок линий — как в сводке: по убыванию суммы, при равенстве по коду.
      const currencies = sumByCurrency([...buckets.values()].flat()).map((row) => row.currency)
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
