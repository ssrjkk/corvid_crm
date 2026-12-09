// @vitest-environment jsdom
import { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createRoot, type Root } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"

vi.mock("@/lib/trpc/client", () => import("../helpers/trpc-mock").then((m) => ({ trpc: m.trpc })))

import CalendarPage from "@/app/(dashboard)/calendar/page"
import { LIST_PAGE_DEFAULT, LIST_PAGE_MAX } from "@/lib/list-limits"
import { queryArgs, queryRefetch, resetTrpcMock, setQuery } from "../helpers/trpc-mock"

type Kind = "tasks" | "projects"
type Input = {
  take: number
  skip: number
  dueFrom?: string
  dueTo?: string
  deadlineFrom?: string
  deadlineTo?: string
}
type Task = { id: string; title: string; dueDate: string; status: string; dealId: string | null }
type Project = { id: string; name: string; deadline: string }

const task = (n: number, day = "2026-12-05"): Task => ({
  id: `t${n}`, title: `Задача ${n}`, dueDate: `${day}T00:00:00.000Z`, status: "TODO", dealId: `d${n}`,
})
const project = (n: number, day = "2026-12-06"): Project => ({
  id: `p${n}`, name: `Проект ${n}`, deadline: `${day}T00:00:00.000Z`,
})

let root: Root | null = null
let host: HTMLDivElement
let tasks: Task[] = []
let projects: Project[] = []

function input(kind: Kind): Input {
  return (queryArgs(`${kind}.getAll`) as [Input])[0]
}

/** Same bounded/date-filtered contract as getAll, without opening SQLite. */
function respond(kind: Kind) {
  const request = input(kind)
  const from = kind === "tasks" ? request.dueFrom : request.deadlineFrom
  const to = kind === "tasks" ? request.dueTo : request.deadlineTo
  const rows = (kind === "tasks" ? tasks : projects).filter((row) => {
    const day = ("dueDate" in row ? row.dueDate : row.deadline).slice(0, 10)
    return (!from || day >= from) && (!to || day <= to)
  })
  const limit = Math.min(request.take, LIST_PAGE_MAX)
  const offset = Math.min(request.skip, Math.max(0, Math.ceil(rows.length / limit) - 1) * limit)
  setQuery(`${kind}.getAll`, {
    data: { items: rows.slice(offset, offset + limit), total: rows.length, limit, offset },
  })
}

async function renderPage() {
  await act(async () => { root?.render(<CalendarPage />) })
}

async function settle(...kinds: Kind[]) {
  kinds.forEach(respond)
  await renderPage()
}

async function mount() {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  setQuery("tasks.getAll", { isPending: true })
  setQuery("projects.getAll", { isPending: true })
  await renderPage()
  await settle("tasks", "projects")
}

function button(label: string, within: ParentNode = host): HTMLButtonElement {
  const found = Array.from(within.querySelectorAll<HTMLButtonElement>("button"))
    .find((node) => (node.getAttribute("aria-label") ?? node.textContent?.trim()) === label)
  expect(found, `Нет кнопки «${label}»`).toBeTruthy()
  return found!
}

function pager(kind: Kind): HTMLElement {
  const label = kind === "tasks" ? "задач" : "проектов"
  const found = host.querySelector<HTMLElement>(`nav[aria-label="Страницы: ${label} календаря"]`)
  expect(found, `Нет независимой пагинации ${kind}`).toBeTruthy()
  return found!
}

function disclosure(): HTMLButtonElement {
  const found = host.querySelector<HTMLButtonElement>("button[aria-expanded]")
  expect(found, "Скрытые события должны открываться кнопкой").toBeTruthy()
  return found!
}

function link(title: string): HTMLAnchorElement | undefined {
  return Array.from(host.querySelectorAll<HTMLAnchorElement>("a[href]"))
    .find((node) => node.textContent === title)
}

async function click(node: HTMLElement) {
  await act(async () => {
    node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }))
  })
}

async function navigate(label: string) {
  const target = button(label)
  setQuery("tasks.getAll", { isPending: true })
  setQuery("projects.getAll", { isPending: true })
  await click(target)
  await settle("tasks", "projects")
}

async function page(kind: Kind, direction = "Вперёд") {
  const target = button(direction, pager(kind))
  expect(target.disabled).toBe(false)
  setQuery(`${kind}.getAll`, { isPending: true })
  await click(target)
  await settle(kind)
}

/**
 * jsdom does not perform native keyboard default actions. Dispatch bubbling keys,
 * then emulate only the uncancelled native <button> click (detail=0). A div or a
 * non-focusable/disabled control must fail rather than being made clickable here.
 */
async function activateWithKeyboard(node: HTMLButtonElement, key: "Enter" | " ") {
  expect(node.tagName).toBe("BUTTON")
  expect(node.disabled).toBe(false)
  expect(node.tabIndex).toBe(0)
  await act(async () => {
    node.focus()
    expect(document.activeElement).toBe(node)
    const down = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
    const up = new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true })
    const nativeClick = () => node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }))
    const allowDown = node.dispatchEvent(down)
    if (key === "Enter" && allowDown) nativeClick()
    const allowUp = node.dispatchEvent(up)
    if (key === " " && allowDown && allowUp) nativeClick()
  })
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date(2026, 11, 5, 12))
  resetTrpcMock()
  tasks = []
  projects = []
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  host?.remove()
  vi.useRealTimers()
})

describe("Calendar: visible grid and bounded requests", () => {
  it("disables both queries until the client knows the month", () => {
    const html = renderToStaticMarkup(<CalendarPage />)
    expect(html).toContain("Загрузка календаря…")
    for (const kind of ["tasks", "projects"] as const) {
      expect(queryArgs(`${kind}.getAll`)?.[1]).toMatchObject({ enabled: false })
    }
  })

  it("requests all 35/42 visible days, including adjacent months, on next/previous/today", async () => {
    tasks = [task(1, "2026-11-30"), task(2, "2027-01-03"), task(3, "2026-11-29")]
    projects = [project(1, "2026-11-30"), project(2, "2027-01-03"), project(3, "2027-01-04")]
    await mount()

    const expectRange = (from: string, to: string, days: number) => {
      expect(input("tasks")).toEqual({ take: LIST_PAGE_DEFAULT, skip: 0, dueFrom: from, dueTo: to })
      expect(input("projects")).toEqual({ take: LIST_PAGE_DEFAULT, skip: 0, deadlineFrom: from, deadlineTo: to })
      expect(host.querySelectorAll(".min-h-28")).toHaveLength(days)
      for (const kind of ["tasks", "projects"] as const) {
        const options = queryArgs(`${kind}.getAll`)?.[1] as { enabled: boolean; placeholderData?: unknown }
        expect(options.enabled).toBe(true)
        expect(options.placeholderData, "Не переносить строки предыдущего месяца").toBeUndefined()
      }
    }
    expectRange("2026-11-30", "2027-01-03", 35)
    expect(link("Задача 1")).toBeTruthy()
    expect(link("Задача 2")).toBeTruthy()
    expect(link("Проект 1")).toBeTruthy()
    expect(link("Проект 2")).toBeTruthy()
    expect(link("Задача 3")).toBeUndefined()
    expect(link("Проект 3")).toBeUndefined()
    // Midnight UTC is a stored calendar day, not a viewer-local timestamp.
    expect(link("Задача 1")?.closest(".min-h-28")?.querySelector("span")?.textContent).toBe("30")
    expect(link("Проект 2")?.closest(".min-h-28")?.querySelector("span")?.textContent).toBe("3")

    await navigate("Следующий месяц")
    expectRange("2026-12-28", "2027-01-31", 35)
    expect(link("Задача 1")).toBeUndefined()
    expect(link("Проект 3")).toBeTruthy()
    await navigate("Сегодня")
    expectRange("2026-11-30", "2027-01-03", 35)
    await navigate("Предыдущий месяц")
    expectRange("2026-10-26", "2026-12-06", 42)
  })

  it("does not show previous-month rows while the new range is loading", async () => {
    tasks = [task(1)]
    projects = [project(1)]
    await mount()
    const next = button("Следующий месяц")
    setQuery("tasks.getAll", { isPending: true })
    setQuery("projects.getAll", { isPending: true })
    await click(next)
    expect(host.textContent).toContain("Загрузка календаря…")
    expect(link("Задача 1")).toBeUndefined()
    expect(link("Проект 1")).toBeUndefined()
    await settle("tasks", "projects")
    expect(host.textContent).not.toContain("Загрузка календаря…")
    expect(link("Задача 1")).toBeUndefined()
    expect(link("Проект 1")).toBeUndefined()
  })
})

describe("Calendar: accessible day disclosure", () => {
  it("reaches the fourth event by mouse and collapses it again", async () => {
    tasks = [task(1), task(2), task(3)]
    projects = [project(4, "2026-12-05")]
    await mount()
    const more = disclosure()
    expect(more.textContent).toContain("+1 ещё")
    expect(more.getAttribute("aria-expanded")).toBe("false")
    expect(link("Проект 4")).toBeUndefined()
    await click(more)
    expect(more.getAttribute("aria-expanded")).toBe("true")
    const overflow = document.getElementById(more.getAttribute("aria-controls")!)!
    expect(overflow.hidden).toBe(false)
    expect(overflow.contains(link("Проект 4")!)).toBe(true)
    expect(link("Проект 4")?.getAttribute("href")).toBe("/projects/p4")
    await click(more)
    expect(more.getAttribute("aria-expanded")).toBe("false")
    expect(overflow.hidden).toBe(true)
    expect(link("Проект 4")).toBeUndefined()
  })

  it.each(["Enter", " "] as const)("supports native %j activation and puts the fourth link next in tab order", async (key) => {
    tasks = [task(1), task(2), task(3), task(4)]
    await mount()
    const more = disclosure()
    await activateWithKeyboard(more, key)
    expect(more.getAttribute("aria-expanded")).toBe("true")
    expect(document.activeElement).toBe(more)
    const fourth = link("Задача 4")!
    expect(fourth.getAttribute("href")).toBe("/deals/d4")
    const focusable = Array.from(host.querySelectorAll("button:not(:disabled), a[href], [tabindex='0']"))
    expect(focusable[focusable.indexOf(more) + 1]).toBe(fourth)
    fourth.focus()
    expect(document.activeElement).toBe(fourth)
    await activateWithKeyboard(more, key)
    expect(link("Задача 4")).toBeUndefined()
    expect(more.getAttribute("aria-expanded")).toBe("false")
  })
})

describe("Calendar: every page is reachable", () => {
  it("independently pages through >200 tasks and projects with honest totals", async () => {
    tasks = Array.from({ length: 205 }, (_, i) => task(i + 1))
    projects = Array.from({ length: 206 }, (_, i) => project(i + 1))
    await mount()
    expect(host.textContent).toContain("Задачи за период: 205")
    expect(host.textContent).toContain("Проекты за период: 206")
    expect(host.textContent).toContain("выбранные страницы задач и проектов")
    expect(host.textContent).not.toContain("событий в месяце:")
    expect(button("Назад", pager("tasks")).disabled).toBe(true)
    expect(button("Назад", pager("projects")).disabled).toBe(true)

    for (const skip of [50, 100, 150, 200]) {
      await page("tasks")
      expect(input("tasks")).toMatchObject({ take: LIST_PAGE_DEFAULT, skip })
      expect(input("projects").skip).toBe(0)
      expect(link(`Задача ${skip + 1}`)).toBeTruthy()
      expect(link("Задача 1")).toBeUndefined()
      expect(link("Проект 1")).toBeTruthy()
    }
    expect(pager("tasks").textContent).toContain("201–205")
    expect(button("Вперёд", pager("tasks")).disabled).toBe(true)
    await click(disclosure())
    expect(link("Задача 205")).toBeTruthy()

    for (const skip of [50, 100, 150, 200]) {
      await page("projects")
      expect(input("projects")).toMatchObject({ take: LIST_PAGE_DEFAULT, skip })
      expect(input("tasks").skip).toBe(200)
      expect(link(`Проект ${skip + 1}`)).toBeTruthy()
      expect(link("Проект 1")).toBeUndefined()
      expect(link("Задача 201")).toBeTruthy()
      expect(disclosure().getAttribute("aria-expanded")).toBe("false")
    }
    const projectMore = host.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")[1]
    await click(projectMore)
    expect(link("Проект 206")?.getAttribute("href")).toBe("/projects/p206")
    expect(pager("projects").textContent).toContain("201–206")
    expect(button("Вперёд", pager("projects")).disabled).toBe(true)
    await page("tasks", "Назад")
    expect(input("tasks").skip).toBe(150)
    expect(input("projects").skip).toBe(200)
    expect(link("Задача 151")).toBeTruthy()
  })

  it("resets both page offsets and disclosure on month navigation and Today", async () => {
    tasks = Array.from({ length: 60 }, (_, i) => task(i + 1))
    projects = Array.from({ length: 60 }, (_, i) => project(i + 1))
    await mount()
    for (const destination of ["Предыдущий месяц", "Следующий месяц", "Сегодня"]) {
      await page("tasks")
      await page("projects")
      await click(disclosure())
      expect(disclosure().getAttribute("aria-expanded")).toBe("true")
      await navigate(destination)
      expect(input("tasks").skip).toBe(0)
      expect(input("projects").skip).toBe(0)
      expect(disclosure().getAttribute("aria-expanded")).toBe("false")
      expect(link("Задача 4")).toBeUndefined()
    }
  })

  it("uses the server's corrected offset when the last page shrinks", async () => {
    tasks = Array.from({ length: 205 }, (_, i) => task(i + 1))
    await mount()
    for (let n = 0; n < 4; n++) await page("tasks")
    tasks = tasks.slice(0, 51)
    await settle("tasks")
    expect(pager("tasks").textContent).toContain("51–51")
    expect(link("Задача 51")).toBeTruthy()
    await page("tasks", "Назад")
    expect(input("tasks").skip).toBe(0)
    expect(link("Задача 1")).toBeTruthy()
  })
})

describe("Calendar: loading, errors and empty results remain distinct", () => {
  it.each(["tasks", "projects"] as const)("keeps %s errors retryable instead of reporting zero events", async (kind) => {
    await mount()
    const other = kind === "tasks" ? "projects" : "tasks"
    setQuery(`${other}.getAll`, { isPending: true })
    setQuery(`${kind}.getAll`, { isError: true, error: new Error("503") })
    await renderPage()
    const subject = kind === "tasks" ? "задачи" : "проекты"
    expect(host.textContent).toContain(`Не удалось загрузить ${subject}`)
    expect(host.textContent).not.toContain("Загрузка календаря…")
    expect(host.textContent).not.toContain("за период: 0")
    await click(button("Повторить"))
    expect(queryRefetch(`${kind}.getAll`)).toHaveBeenCalledTimes(1)
    await settle("tasks", "projects")
    expect(host.textContent).not.toContain("Не удалось загрузить")
    expect(host.textContent).toContain("Задачи за период: 0")
    expect(host.textContent).toContain("Проекты за период: 0")
    expect(host.querySelectorAll(".min-h-28")).toHaveLength(35)
    expect(host.querySelectorAll("a[href], button[aria-expanded], nav")).toHaveLength(0)
  })
})
