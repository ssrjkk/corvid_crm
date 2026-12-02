// @vitest-environment jsdom
import { act } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import { createRoot, type Root } from "react-dom/client"

// Тот же harness, что в query-error-states.test.tsx: мок tRPC позволяет задать
// ответ виджета и ПОСМОТРЕТЬ, какой input страница передала на сервер.
vi.mock("@/lib/trpc/client", () => import("../helpers/trpc-mock").then((m) => ({ trpc: m.trpc })))
vi.mock("@/lib/use-permissions", () => ({
  usePermissions: () => ({ canWrite: true, canDelete: true, role: "ADMIN" }),
}))

import { queryArgs, resetTrpcMock, setQuery } from "../helpers/trpc-mock"
import DashboardPage from "@/app/(dashboard)/dashboard/page"

type WidgetTask = { id: string; title: string; status: string; deal: { id: string } | null }

const task = (n: number, status = "TODO", deal: { id: string } | null = null): WidgetTask => ({
  id: `t${n}`,
  title: `Задача ${n}`,
  status,
  deal,
})

function withWidgets(widgets: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  setQuery("analytics.getSummary", {
    data: { totalDeals: 0, valueByCurrency: [], openTasks: 0, totalContacts: 0, activeProjects: 0 },
  })
  setQuery("analytics.getFunnel", { data: [] })
  setQuery("analytics.getRevenueByMonth", { data: { months: [], series: [] } })
  setQuery("analytics.getTaskWidgets", { data: widgets, ...extra })
}

let root: Root | null = null

/** Монтируем по-настоящему: только так живут эффекты, а день приходит из них. */
async function mountPage() {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(<DashboardPage />)
  })
  return { html: host.innerHTML, args: () => queryArgs("analytics.getTaskWidgets") }
}

beforeEach(() => {
  const previous = root
  root = null
  if (previous) act(() => previous.unmount())
  resetTrpcMock()
})

describe("W3: виджеты дашборда говорят правду о длине списка", () => {
  it("пока день не известен — запрос не летит и карточка не врет «нет задач»", async () => {
    withWidgets({ todayTasks: [], overdueTasks: [], todayTotal: 0, overdueTotal: 0 }, { isPending: true })
    const html = renderToStaticMarkup(<DashboardPage />)
    expect(html).toContain("Загрузка задач…")
    expect(html).not.toContain("Нет задач на сегодня")
    expect(html).not.toContain("Нет просроченных задач")
  })

  it("день приходит после гидрации и улетает на сервер форматом ГГГГ-ММ-ДД", async () => {
    withWidgets({ todayTasks: [], overdueTasks: [], todayTotal: 0, overdueTotal: 0 })
    const { args } = await mountPage()
    const [input, options] = (args() ?? []) as [{ today: string }, { enabled: boolean }]
    expect(input.today).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(options.enabled).toBe(true)
  })

  it("полночь на открытой странице: день переезжает и запрос уходит новым числом", async () => {
    withWidgets({ todayTasks: [], overdueTasks: [], todayTotal: 0, overdueTotal: 0 })
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] })
    try {
      // Локальные компоненты даты — чтобы проверка не зависела от пояса сборки.
      vi.setSystemTime(new Date(2026, 11, 5, 23, 59, 30))
      const { args } = await mountPage()
      const dayInput = () => (args() as [{ today: string }])[0].today
      expect(dayInput()).toBe("2026-12-05")
      vi.setSystemTime(new Date(2026, 11, 6, 0, 0, 45))
      await act(() => {
        vi.advanceTimersByTime(60_000)
      })
      expect(dayInput()).toBe("2026-12-06")
    } finally {
      vi.useRealTimers()
    }
  })

  it("показано 5 из 12 — сноска называется, а не молчит", () => {
    withWidgets({
      todayTasks: [1, 2, 3, 4, 5].map((n) => task(n)),
      overdueTasks: [6, 7].map((n) => task(n, "IN_PROGRESS")),
      todayTotal: 12,
      overdueTotal: 9,
    })
    const html = renderToStaticMarkup(<DashboardPage />)
    expect(html).toContain("Показаны 5 из 12")
    expect(html).toContain("Показаны 2 из 9")
  })

  it("весь список на карточке — сноски нет (не выдумываем усечение)", () => {
    withWidgets({
      todayTasks: [1, 2].map((n) => task(n)),
      overdueTasks: [],
      todayTotal: 2,
      overdueTotal: 0,
    })
    const html = renderToStaticMarkup(<DashboardPage />)
    expect(html).not.toContain("Показаны")
    expect(html).toContain("Нет просроченных задач")
  })

  it("статус — русский лейбл из labels.ts, сырой enum в разметке запрещён", () => {
    withWidgets({
      todayTasks: [task(1, "IN_PROGRESS"), task(2, "REVIEW")],
      overdueTasks: [task(3, "TODO", { id: "d1" })],
      todayTotal: 2,
      overdueTotal: 1,
    })
    const html = renderToStaticMarkup(<DashboardPage />)
    expect(html).toContain("В работе")
    expect(html).toContain("На проверке")
    expect(html).toContain("К выполнению")
    for (const raw of ["IN_PROGRESS", "REVIEW", "TODO"]) expect(html).not.toContain(raw)
    // Ссылка по-прежнему ведёт на сделку задачи.
    expect(html).toContain('href="/deals/d1"')
  })
})
