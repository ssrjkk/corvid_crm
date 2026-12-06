// @vitest-environment jsdom
import { act } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { createRoot, type Root } from "react-dom/client"

/**
 * Волна C: wiring кнопки CSV-импорта. tests/unit/csv-import.test.ts покрыл
 * importCsvRows (разбор и счётчики), но не кнопку: именно здесь живут потолок
 * размера, сброс file-input (без него повторный выбор того же файла молча
 * ничего не делает), текст тоста и занятое состояние. Статический разметчик
 * эти пути не касается, поэтому монтируем по-настоящему: jsdom, createRoot,
 * act и настоящий change-ивент. Новых зависимостей нет.
 */
const { toasts } = vi.hoisted(() => ({
  toasts: { error: [] as string[], success: [] as string[] },
}))

vi.mock("sonner", () => ({
  toast: {
    error: (message: string) => {
      toasts.error.push(message)
    },
    success: (message: string) => {
      toasts.success.push(message)
    },
  },
}))

import { ImportCsvButton, MAX_CSV_BYTES } from "@/components/import-csv-button"

/**
 * В jsdom `input.value` у file-input всегда пустой (браузерное «C:\fakepath\…»
 * не воспроизводится), поэтому проверка «компонент сбросил input» на голом
 * value была бы тавтологией. Ставим над value шпион: пишем ненулевой маркер
 * вручную и смотрим, обнулил ли его компонент.
 */
async function mount(importRow: (cells: string[]) => Promise<unknown>) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const host = document.createElement("div")
  document.body.append(host)
  const state = { done: 0, valueWrites: [] as string[] }
  const root: Root = createRoot(host)
  await act(async () => {
    root.render(<ImportCsvButton importRow={importRow} onDone={() => { state.done++ }} />)
  })
  const input = host.querySelector('input[type="file"]') as HTMLInputElement
  const button = host.querySelector("button") as HTMLButtonElement
  expect(input, "кнопка не отдала скрытый file-input").toBeTruthy()
  expect(button, "кнопка не отрендерилась").toBeTruthy()

  let value = "fakepath:импорт.csv"
  Object.defineProperty(input, "value", {
    configurable: true,
    get: () => value,
    set: (next: string) => {
      state.valueWrites.push(next)
      value = next
    },
  })

  return {
    state,
    input,
    button,
    host,
    root,
    async pick(file: File) {
      Object.defineProperty(input, "files", { value: [file], configurable: true })
      await act(async () => {
        // bubbles обязателен: React 19 вешает слушатели на контейнер root,
        // а не на сам input — без всплытия событие просто не доходит.
        input.dispatchEvent(new Event("change", { bubbles: true }))
      })
    },
  }
}

const csv = (body: string) => new File([body], "импорт.csv", { type: "text/csv" })

beforeEach(() => {
  toasts.error.length = 0
  toasts.success.length = 0
})

describe("ImportCsvButton: потолок размера", () => {
  it("файл выше лимита не читается, а тост называет мегабайты из константы", async () => {
    const seen: string[][] = []
    const ui = await mount(async (cells) => { seen.push(cells) })
    await ui.pick(csv("x".repeat(MAX_CSV_BYTES + 1)))

    expect(seen, "сверхлимита файл дошёл до импорта").toEqual([])
    expect(ui.state.done).toBe(0)
    expect(toasts.success).toEqual([])
    expect(toasts.error).toEqual([
      `Файл слишком большой (лимит ${MAX_CSV_BYTES / (1024 * 1024)} МБ)`,
    ])
    expect(ui.state.valueWrites, "input не сброшен — тот же файл не выбрать").toContain("")
    await act(async () => ui.root.unmount())
    ui.host.remove()
  })
})

describe("ImportCsvButton: круг импорта", () => {
  it("заголовок пропущен, строки доехали по ячейкам, счётчик и onDone честные", async () => {
    const seen: string[][] = []
    const ui = await mount(async (cells) => { seen.push(cells) })
    await ui.pick(csv("Имя;Email\nИван;ivan@x.ru\nМария;m@x.ru\n"))

    expect(seen).toEqual([
      ["Иван", "ivan@x.ru"],
      ["Мария", "m@x.ru"],
    ])
    expect(toasts.success).toEqual(["Импортировано: 2"])
    expect(toasts.error).toEqual([])
    expect(ui.state.done).toBe(1)
    expect(ui.state.valueWrites).toContain("")
    await act(async () => ui.root.unmount())
    ui.host.remove()
  })

  it("строка-неудача не рвёт импорт и видна в счётчике пропущенных", async () => {
    const seen: string[][] = []
    const ui = await mount(async (cells) => {
      if (cells[0] === "Пётр") throw new Error("дубликат")
      seen.push(cells)
    })
    await ui.pick(csv("Имя;Email\nИван;a@x.ru\nПётр;b@x.ru\n"))

    expect(seen).toEqual([["Иван", "a@x.ru"]])
    expect(toasts.success).toEqual(["Импортировано: 1, пропущено: 1"])
    expect(ui.state.done).toBe(1)
    await act(async () => ui.root.unmount())
    ui.host.remove()
  })

  it("файл только с заголовком — русская ошибка и ни одного импорта", async () => {
    const seen: string[][] = []
    const ui = await mount(async (cells) => { seen.push(cells) })
    await ui.pick(csv("Имя;Email\n"))

    expect(seen).toEqual([])
    expect(ui.state.done).toBe(0)
    expect(toasts.success).toEqual([])
    expect(toasts.error).toHaveLength(1)
    expect(toasts.error[0]).toMatch(/нет строк/)
    expect(ui.state.valueWrites, "после отказа input обязан быть очищен").toContain("")
    await act(async () => ui.root.unmount())
    ui.host.remove()
  })

  it("файл, который не прочитался, — общий тост, а не падение страницы", async () => {
    const ui = await mount(async () => {})
    const broken = csv("Имя;Email\nИван;a@x.ru\n")
    broken.text = () => Promise.reject(new Error("диск отвалился"))
    await ui.pick(broken)

    expect(ui.state.done).toBe(0)
    expect(toasts.success).toEqual([])
    expect(toasts.error).toEqual(["Не удалось прочитать файл"])
    await act(async () => ui.root.unmount())
    ui.host.remove()
  })

  it("пока импорт идёт, кнопка занята и не принимает второй файл", async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const ui = await mount(async () => { await gate })
    await ui.pick(csv("Имя;Email\nИван;a@x.ru\n"))

    expect(ui.button.textContent).toContain("Импорт…")
    expect(ui.button.disabled).toBe(true)
    await act(async () => { release() })

    expect(ui.button.textContent).toContain("Импорт")
    expect(ui.button.disabled).toBe(false)
    expect(ui.state.done).toBe(1)
    await act(async () => ui.root.unmount())
    ui.host.remove()
  })

  it("тот же файл можно выбрать второй раз: сброс input не сломан", async () => {
    let calls = 0
    const ui = await mount(async () => { calls++ })
    const file = csv("Имя;Email\nИван;a@x.ru\n")
    await ui.pick(file)
    await ui.pick(file)

    expect(calls).toBe(2)
    expect(ui.state.valueWrites).toContain("")
    await act(async () => ui.root.unmount())
    ui.host.remove()
  })
})
