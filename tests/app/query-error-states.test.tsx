// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"

// Единственный способ задать состояние запроса без живого сервера — подменить
// клиент (тот же harness, что в verso/tests). Новые зависимости не заводятся:
// @testing-library в corvid нет, а «что именно отрендерилось» статическим
// разметчиком проверяется так же строго.
vi.mock("@/lib/trpc/client", () => import("../helpers/trpc-mock").then((m) => ({ trpc: m.trpc })))
vi.mock("@/lib/use-permissions", () => ({
  usePermissions: () => ({ canWrite: true, canDelete: true, role: "ADMIN" }),
}))

import { resetTrpcMock, setQuery } from "../helpers/trpc-mock"
import { LIST_PAGE_DEFAULT } from "@/lib/list-limits"
import DealsPage from "@/app/(dashboard)/deals/page"
import DashboardPage from "@/app/(dashboard)/dashboard/page"
import CalendarPage from "@/app/(dashboard)/calendar/page"

/**
 * W4: `getAll` отдаёт страницу `{items,total,limit,offset}`, а не массив. Мок
 * обязан везти ту же форму: на голом массиве страница прочла бы `data?.items`
 * как `undefined` → `[]`, и «пусто»/«есть данные» различались бы по воле мока,
 * а не по коду страницы.
 */
const listPage = <T,>(items: T[]) => ({
  items,
  total: items.length,
  limit: LIST_PAGE_DEFAULT,
  offset: 0,
})

beforeEach(() => {
  resetTrpcMock()
})

describe("W1: список сделок различает «пусто» и «не загрузилось»", () => {
  it("ошибка запроса — экран ошибки, а не «Сделок пока нет»", () => {
    setQuery("deals.getAll", { isError: true, error: new Error("NETWORK_ERROR") })
    setQuery("customFields.getAll", { data: listPage([]) })
    const html = renderToStaticMarkup(<DealsPage />)
    expect(html).toContain("Не удалось загрузить сделки")
    expect(html).not.toContain("Сделок пока нет — создайте первую")
  })

  it("пустая база — по-прежнему честное пустое состояние", () => {
    setQuery("deals.getAll", { data: listPage([]) })
    setQuery("customFields.getAll", { data: listPage([]) })
    const html = renderToStaticMarkup(<DealsPage />)
    expect(html).toContain("Сделок пока нет — создайте первую")
    expect(html).not.toContain("Не удалось загрузить")
  })

  it("данные есть — ни ошибки, ни пустоты", () => {
    setQuery("deals.getAll", {
      data: listPage([
        { id: "d1", title: "Тест", value: 100000, currency: "RUB", status: "OPEN", createdAt: "2026-11-30T10:00:00.000Z" },
      ]),
    })
    setQuery("customFields.getAll", { data: listPage([]) })
    const html = renderToStaticMarkup(<DealsPage />)
    expect(html).toContain("Тест")
    expect(html).not.toContain("Не удалось загрузить")
    expect(html).not.toContain("Сделок пока нет")
  })
})

describe("W1: дашборд не выдаёт ноль вместо ответа сервера", () => {
  it("ошибка сводки — экран ошибки и прочерк, а не «Сделки: 0»", () => {
    setQuery("analytics.getSummary", { isError: true, error: new Error("500") })
    setQuery("analytics.getFunnel", { data: [] })
    setQuery("analytics.getRevenueByMonth", { data: { months: [], series: [] } })
    setQuery("analytics.getTaskWidgets", { data: { todayTasks: [], overdueTasks: [] } })
    const html = renderToStaticMarkup(<DashboardPage />)
    expect(html).toContain("Не удалось загрузить сводку")
    expect(html).not.toMatch(/Сделки[\s\S]{0,600}?tabular-nums">0</)
    expect(html).toContain("tabular-nums\">—<")
  })

  it("сводка получена — числа настоящие", () => {
    setQuery("analytics.getSummary", {
      data: {
        totalDeals: 7,
        valueByCurrency: [{ currency: "RUB", total: 125000 }],
        openTasks: 3,
        totalContacts: 11,
        activeProjects: 2,
      },
    })
    setQuery("analytics.getFunnel", { data: [{ name: "Новая", count: 4, color: "#2E6E7E" }] })
    setQuery("analytics.getRevenueByMonth", { data: { months: [], series: [] } })
    setQuery("analytics.getTaskWidgets", { data: { todayTasks: [], overdueTasks: [] } })
    const html = renderToStaticMarkup(<DashboardPage />)
    expect(html).toContain(">7<")
    expect(html).not.toContain("Не удалось загрузить")
  })
})

describe("W1: календарь сообщает о невыполненном запросе", () => {
  it("ошибка задач — видно, что сетка не построена", () => {
    setQuery("tasks.getAll", { isError: true, error: new Error("503") })
    setQuery("projects.getAll", { data: listPage([]) })
    const html = renderToStaticMarkup(<CalendarPage />)
    expect(html).toContain("Не удалось загрузить задачи")
  })

  it("пустые задачи — не ошибка", () => {
    setQuery("tasks.getAll", { data: listPage([]) })
    setQuery("projects.getAll", { data: listPage([]) })
    const html = renderToStaticMarkup(<CalendarPage />)
    expect(html).not.toContain("Не удалось загрузить")
  })
})
