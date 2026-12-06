"use client"

import { useMemo, useSyncExternalStore } from "react"
import { trpc } from "@/lib/trpc/client"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { QueryError } from "@/components/query-error"
import { StatusBadge } from "@/components/status-badge"
import { formatMoney, formatCompactMoney, isoLocalDay } from "@/lib/labels"
import { Handshake, CheckSquare, Users, FolderKanban } from "lucide-react"
import Link from "next/link"
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, LineChart, Line } from "recharts"

/**
 * Усечение списка обязано быть видно: пять строк из двенадцати без сноски
 * читаются как «на сегодня ровно пять задач».
 */
function ShownOf({ total, shown }: { total: number; shown: number }) {
  if (total <= shown) return null
  return (
    <p className="text-xs text-muted-foreground tabular-nums">{`Показаны ${shown} из ${total}`}</p>
  )
}

const DAY_POLL_MS = 60_000

/**
 * Календарный день браузера. В статическом prerender `new Date()` запрещён
 * (Cache Components: значение запекается в сборку), поэтому серверный снимок
 * пуст, а день приходит на клиенте — тот же приём, что `mounted` у темы.
 * Опрос по таймеру обязателен: без него день замораживался бы на моменте
 * монтирования, и страница, пережившая полночь, продолжала бы показывать
 * «сегодня» вчерашним числом.
 */
function subscribeBrowserDay(onStoreChange: () => void) {
  let last = isoLocalDay(new Date())
  const id = setInterval(() => {
    const day = isoLocalDay(new Date())
    if (day === last) return
    last = day
    onStoreChange()
  }, DAY_POLL_MS)
  return () => clearInterval(id)
}

function useBrowserDay() {
  return useSyncExternalStore(subscribeBrowserDay, () => isoLocalDay(new Date()), () => "")
}

/**
 * Часовой пояс браузера: по нему режутся месяцы графика выручки, потому что
 * дата «Закрыта:» на карточке сделки напечатана в этом же поясе (W5). Сервер
 * пояса зрителя не знает, поэтому снимок пуст и запрос стартует после
 * гидрации — тот же приём, что с днём в useBrowserDay. Пояс за сессию
 * не меняется, поэтому подписываться здесь не на что.
 */
function useBrowserZone() {
  return useSyncExternalStore(
    () => () => {},
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    () => ""
  )
}

/** Цвета линий — только токены графика (дизайн-система), по индексу серии. */
const CHART_STROKES = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
]

export default function DashboardPage() {
  // V27 «Ресурсы»: сводка одним lightweight-запросом (count/aggregate на сервере),
  // а не четыре getAll с полными связями — ради пяти чисел на карточках.
  const {
    data: summary,
    isLoading: summaryLoading,
    isError: summaryFailed,
    refetch: refetchSummary,
  } = trpc.analytics.getSummary.useQuery()
  const { data: funnel, isError: funnelFailed, refetch: refetchFunnel } = trpc.analytics.getFunnel.useQuery()
  // Месяцы графика спрашиваются в поясе браузера: сервер не знает, в каком
  // поясе зритель читает «Закрыта:» на карточке сделки (W5).
  const zone = useBrowserZone()
  const { data: revenue, isError: revenueFailed, refetch: refetchRevenue } = trpc.analytics.getRevenueByMonth.useQuery(
    { timeZone: zone },
    { enabled: Boolean(zone) }
  )
  // День для корзин спрашиваем у браузера: именно он напечатан на карточке
  // задачи. Сервер своего пояса за пользователя не знает (W3).
  const today = useBrowserDay()
  const {
    data: taskWidgets,
    isPending: widgetsPending,
    isError: tasksFailed,
    refetch: refetchTasks,
  } = trpc.analytics.getTaskWidgets.useQuery({ today }, { enabled: Boolean(today) })

  // recharts читает данные строками «месяц → колонка на валюту», поэтому
  // раздельные оси и серии сервера собираются здесь.
  const revenueRows = useMemo(() => {
    if (!revenue) return []
    return revenue.months.map((month, index) =>
      Object.fromEntries([
        ["month", month.label],
        ...revenue.series.map((series) => [series.currency, series.totals[index] ?? 0]),
      ])
    )
  }, [revenue])

  // «Загружается» и «ошибка» — не «ноль»: карточка «Сделки: 0» на пол-экрана
  // до прихода данных врёт так же, как «ноль» после упавшего запроса.
  const summaryPending = summaryLoading || summaryFailed

  // Ноль на карточке при неполученной сводке неотличим от «в CRM правда ноль
  // сделок», поэтому число показывается только когда данные реально есть.
  const totalDeals = summaryPending ? "—" : summary?.totalDeals ?? 0
  // Валюты не смешиваются: каждая сумма форматируется своим кодом (V29).
  const valueLine =
    summary && summary.valueByCurrency.length > 0
      ? summary.valueByCurrency.map(({ currency, total }) => formatMoney(total, currency)).join(" · ")
      : formatMoney(0)
  const openTasks = summaryPending ? "—" : summary?.openTasks ?? 0
  const totalContacts = summaryPending ? "—" : summary?.totalContacts ?? 0
  const activeProjects = summaryPending ? "—" : summary?.activeProjects ?? 0

  const statCards = [
    { title: "Сделки", value: totalDeals, hint: summaryPending ? undefined : `На сумму ${valueLine}`, Icon: Handshake },
    { title: "Активные задачи", value: openTasks, hint: undefined, Icon: CheckSquare },
    { title: "Контакты", value: totalContacts, hint: undefined, Icon: Users },
    { title: "Проекты в работе", value: activeProjects, hint: undefined, Icon: FolderKanban },
  ]

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Дашборд</h1>
        <p className="text-muted-foreground">Обзор вашей CRM</p>
      </div>

      {summaryFailed && <QueryError subject="сводку" detail="Числа ниже прочерком: сервер не ответил." onRetry={refetchSummary} />}


      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        {statCards.map(({ title, value, hint, Icon }) => (
          <Card key={title} className="gap-3 py-4 lg:gap-6 lg:py-6">
            <CardHeader className="flex flex-row items-center justify-between space-y-0 px-4 pb-1 lg:px-6 lg:pb-2">
              <CardTitle className="text-xs font-medium sm:text-sm">{title}</CardTitle>
              <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
            </CardHeader>
            <CardContent className="px-4 lg:px-6">
              <div className="text-2xl font-bold tabular-nums">{value}</div>
              {hint && (
                <p className="mt-1 text-xs text-muted-foreground tabular-nums">{hint}</p>
              )}
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Воронка продаж</CardTitle></CardHeader>
          <CardContent className="sm:h-64">
            {funnelFailed ? (
              <div className="flex h-full min-h-40 items-center">
                <QueryError className="w-full" subject="воронку" onRetry={refetchFunnel} />
              </div>
            ) : funnel && funnel.length > 0 ? (
              <>
                {/* На телефоне подписи этапов в столбчатой диаграмме обрезаются:
                    тот же честный срез данных показываем списком, без скролла. */}
                <div className="space-y-2 sm:hidden">
                  {funnel.map((stage) => (
                    <div
                      key={stage.name}
                      className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm"
                    >
                      <span title={stage.name} className="truncate">{stage.name}</span>
                      <span className="shrink-0 font-medium tabular-nums">{stage.count}</span>
                    </div>
                  ))}
                </div>
                <div className="hidden h-full sm:block">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={funnel}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                      <XAxis dataKey="name" fontSize={12} tick={{ fill: "var(--muted-foreground)" }} tickLine={false} axisLine={{ stroke: "var(--border)" }} />
                      <YAxis allowDecimals={false} fontSize={12} tick={{ fill: "var(--muted-foreground)" }} tickLine={false} axisLine={{ stroke: "var(--border)" }} width={32} />
                      <Tooltip contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: "8px" }} />
                      <Bar dataKey="count" fill="var(--chart-1)" name="Сделок" radius={[6, 6, 0, 0]} isAnimationActive={false} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </>
            ) : (
              <div className="flex h-full min-h-40 items-center justify-center text-sm text-muted-foreground">Нет данных</div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Выручка по месяцам</CardTitle></CardHeader>
          <CardContent className={revenue && revenue.months.length > 0 ? "flex h-64 flex-col gap-2" : "flex flex-1 flex-col items-center justify-center gap-1 py-8 text-center"}>
            {revenueFailed ? (
              <QueryError className="w-full text-left" subject="выручку по месяцам" onRetry={refetchRevenue} />
            ) : revenue && revenue.months.length > 0 ? (
              <>
                {/* Легенда — код валюты обычным текстом, а не цветом recharts:
                    --chart-* как ТЕКСТ не проходят контраст (тот же закон, что
                    запрещает amber-текст в бейдже), а различать серии обязан
                    и тот, кто цвета не видит. */}
                {revenue.series.length > 1 && (
                  <ul aria-label="Валюты на графике" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    {revenue.series.map((series, index) => (
                      <li key={series.currency} className="flex items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ background: CHART_STROKES[index % CHART_STROKES.length] }}
                        />
                        <span className="font-mono">{series.currency}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="min-h-0 flex-1">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={revenueRows}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                      <XAxis dataKey="month" fontSize={12} tick={{ fill: "var(--muted-foreground)" }} tickLine={false} axisLine={{ stroke: "var(--border)" }} />
                      <YAxis fontSize={12} tick={{ fill: "var(--muted-foreground)" }} tickLine={false} axisLine={{ stroke: "var(--border)" }} width={64} tickFormatter={(v) => formatCompactMoney(Number(v))} />
                      <Tooltip formatter={(v, name) => formatMoney(Number(v), String(name))} contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: "8px" }} />
                      {/* Одна линия на валюту: рубли и доллары не складываются в одно число (V29). */}
                      {revenue.series.map((series, index) => (
                        <Line
                          key={series.currency}
                          type="monotone"
                          dataKey={series.currency}
                          stroke={CHART_STROKES[index % CHART_STROKES.length]}
                          strokeWidth={2}
                          name={series.currency}
                          isAnimationActive={false}
                        />
                      ))}
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">Нет закрытых сделок</p>
                <p className="max-w-xs text-xs text-muted-foreground">
                  Отметьте сделку «Выиграна» — и здесь появится динамика по месяцам.
                </p>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Задачи на сегодня</CardTitle></CardHeader>
          <CardContent>
            {tasksFailed ? (
              <QueryError subject="задачи на сегодня" onRetry={refetchTasks} />
            ) : widgetsPending ? (
              <p className="text-sm text-muted-foreground">Загрузка задач…</p>
            ) : taskWidgets?.todayTasks?.length ? (
              <div className="space-y-2">
                {taskWidgets.todayTasks.map((t) => (
                  <Link
                    key={t.id}
                    href={t.deal ? `/deals/${t.deal.id}` : "/tasks"}
                    className="flex items-center justify-between gap-2 rounded-lg border p-2 text-sm hover:bg-accent"
                  >
                    <span title={t.title} className="min-w-0 truncate">{t.title}</span>
                    <StatusBadge kind="task" status={t.status} />
                  </Link>
                ))}
                <ShownOf total={taskWidgets.todayTotal} shown={taskWidgets.todayTasks.length} />
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">Нет задач на сегодня</p>
            )}
            <Link href="/tasks" className="mt-3 inline-block text-sm text-primary hover:underline max-md:py-3">Перейти к задачам</Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Просроченные задачи</CardTitle></CardHeader>
          <CardContent>
            {tasksFailed ? (
              <QueryError subject="просроченные задачи" onRetry={refetchTasks} />
            ) : widgetsPending ? (
              <p className="text-sm text-muted-foreground">Загрузка задач…</p>
            ) : taskWidgets?.overdueTasks?.length ? (
              <div className="space-y-2">
                {taskWidgets.overdueTasks.map((t) => (
                  <Link
                    key={t.id}
                    href={t.deal ? `/deals/${t.deal.id}` : "/tasks"}
                    className="flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-2 text-sm hover:bg-destructive/15"
                  >
                    <span title={t.title} className="min-w-0 truncate">{t.title}</span>
                    <StatusBadge kind="task" status={t.status} />
                  </Link>
                ))}
                <ShownOf total={taskWidgets.overdueTotal} shown={taskWidgets.overdueTasks.length} />
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">Нет просроченных задач</p>
            )}
            <Link href="/tasks" className="mt-3 inline-block text-sm text-primary hover:underline max-md:py-3">Перейти к задачам</Link>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
