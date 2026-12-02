// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"

// Подмена состояния запроса — тот же harness, что в query-error-states.test.tsx.
// next/navigation мокается, потому что `(dashboard)/error.tsx` берёт адрес оттуда,
// а «название раздела» — единственный смысл этой границы.
vi.mock("@/lib/trpc/client", () => import("../helpers/trpc-mock").then((m) => ({ trpc: m.trpc })))
vi.mock("@/lib/use-permissions", () => ({
  usePermissions: () => ({ canWrite: true, canDelete: true, role: "ADMIN" }),
}))

let pathname = "/dashboard"
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
}))

import { resetTrpcMock, setQuery } from "../helpers/trpc-mock"
import DealDetail from "@/app/(dashboard)/deals/[id]/deal-detail"
import DashboardError from "@/app/(dashboard)/error"
import { DetailSkeleton } from "@/components/detail-skeleton"

beforeEach(() => {
  resetTrpcMock()
  pathname = "/dashboard"
})

describe("Волна 3: скелет вместо текстовой заглушки", () => {
  it("детальная страница в ожидании рисует скелет, а не «Загрузка сделки...»", () => {
    setQuery("deals.getById", { isPending: true })
    setQuery("pipeline.getStages", { isPending: true })
    const html = renderToStaticMarkup(<DealDetail dealId="d1" />)
    expect(html).toContain("Загружается сделка")
    expect(html).not.toContain("Загрузка сделки")
    expect(html).not.toContain("Сделка не найдена")
    // Фолбэк не должен предлагать действие: кнопка в скелете — это кликабельный
    // призрак, по которому попадают вместо данных.
    expect(html).not.toContain("<button")
    expect(html).not.toContain("<a ")
    // Пульсирует именно сетка карточки, а не «spinner в пустоте».
    expect(html.match(/animate-pulse/g)?.length).toBeGreaterThanOrEqual(15)
  })

  it("скелет — декорация для экранных читателей: реплика одна, узлы скрыты", () => {
    const html = renderToStaticMarkup(<DetailSkeleton caption="Загружается счёт" />)
    expect(html).toContain("Загружается счёт")
    expect((html.match(/aria-hidden="true"/g) ?? []).length).toBeGreaterThanOrEqual(15)
    expect(html).not.toMatch(/aria-live/)
    // Пульсация только под motion-safe: prefers-reduced-motion гасит её полностью.
    // Ровное количество означает, что ни один `animate-pulse` не влез в класс
    // без префикса — безымянный `animate-pulse` продолжил бы дёргаться.
    const pulses = (html.match(/animate-pulse/g) ?? []).length
    expect(pulses).toBeGreaterThanOrEqual(15)
    expect((html.match(/motion-safe:animate-pulse/g) ?? []).length).toBe(pulses)
  })
})

describe("Волна 3: граница дашборда называет раздел", () => {
  const error = Object.assign(new Error("boom"), { digest: "9f3a" })

  it("по адресу из навигации — подпись раздела и код ошибки", () => {
    pathname = "/invoices/inv-1"
    const html = renderToStaticMarkup(<DashboardError error={error} retry={vi.fn()} />)
    expect(html).toContain("Не удалось открыть раздел «Счета»")
    expect(html).toContain("Код ошибки: 9f3a")
    expect(html).toContain("Попробовать снова")
    expect(html).not.toContain("Что-то сломалось")
  })

  it("вне навигации — честный общий текст, а не выдуманное название", () => {
    pathname = "/whatever-new"
    const html = renderToStaticMarkup(
      <DashboardError error={new Error("boom")} retry={vi.fn()} />,
    )
    expect(html).toContain("Не удалось открыть страницу")
    expect(html).not.toContain("Код ошибки")
  })
})
