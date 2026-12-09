// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
vi.mock("@/lib/trpc/client", () => import("../helpers/trpc-mock").then((m) => ({ trpc: m.trpc })))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }))
import { CommandMenu } from "@/components/command-menu"
import { queryArgs, resetTrpcMock, setQuery } from "../helpers/trpc-mock"

let root: Root
let host: HTMLDivElement
const groups = ["deals", "contacts", "companies", "invoices"]

beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} })
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() })
  resetTrpcMock()
  for (const kind of groups) setQuery(`${kind}.getAll`, { data: { items: [], total: 0, limit: 20, offset: 0 } })
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(<CommandMenu />))
  await act(async () => host.querySelector<HTMLButtonElement>("button")!.click())
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it("передаёт запрос на сервер вместо поиска среди первых 200 записей", async () => {
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Глобальный поиск"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Архивный маяк")
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  expect(document.querySelector('[role="status"]')?.textContent).toBe("Поиск…")
  await act(async () => vi.advanceTimersByTime(250))
  for (const kind of groups) {
    expect(queryArgs(`${kind}.getAll`)?.[0]).toEqual({ take: 20, skip: 0, search: "Архивный маяк" })
  }
})

it("обозначает неполную выдачу и не выдаёт загрузку за отсутствие записей", async () => {
  for (const kind of groups) setQuery(`${kind}.getAll`, { isPending: true })
  await act(async () => root.render(<CommandMenu />))
  expect(document.querySelector('[role="status"]')?.textContent).toBe("Поиск…")
  for (const kind of groups) setQuery(`${kind}.getAll`, { data: { items: [], total: 201, limit: 20, offset: 0 } })
  await act(async () => root.render(<CommandMenu />))
  expect(document.body.textContent).toContain("Уточните запрос")
})
