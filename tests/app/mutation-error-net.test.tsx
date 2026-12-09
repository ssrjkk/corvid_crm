// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { QueryClientProvider, useMutation } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const toasts = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), message: vi.fn() }))
vi.mock("sonner", () => ({ toast: toasts }))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}))

import { createTrpcQueryClient } from "@/lib/trpc/provider"
import { MUTATION_FALLBACK_MESSAGE } from "@/lib/trpc/mutation-error"

/**
 * Проверка того, что сеть подключена, а не только что функция выбора верна:
 * отказ мутации исчезал молча именно потому, что в `QueryClient` не было
 * `mutationCache`. Здесь настоящий `useMutation` из настоящего провайдера.
 */

let root: Root
let host: HTMLDivElement
let pendingError: unknown
let localHandler: ReturnType<typeof vi.fn>

function Probe({ local }: { local: boolean }) {
  const mutation = useMutation({
    mutationKey: ["probe"],
    mutationFn: async () => {
      throw pendingError
    },
    ...(local ? { onError: localHandler } : {}),
  })
  return (
    <button type="button" onClick={() => void mutation.mutate(undefined as never)}>
      выполнить
    </button>
  )
}

async function run(error: unknown, local = false) {
  pendingError = error
  const push = vi.fn()
  const client = createTrpcQueryClient((href) => push(href))
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <Probe local={local} />
      </QueryClientProvider>
    )
  })
  const button = host.querySelector("button")
  expect(button).not.toBeNull()
  await act(async () => {
    button!.click()
  })
  return push
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  localHandler = vi.fn()
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  vi.clearAllMocks()
})

describe("глобальная обработка отказа мутации", () => {
  it("отказ без локального onError показывается тостом с серверным текстом", async () => {
    await run({ message: "Сделка уже изменена", data: { code: "CONFLICT" } })
    expect(toasts.error).toHaveBeenCalledTimes(1)
    expect(toasts.error).toHaveBeenCalledWith("Сделка уже изменена")
  })

  it("отказ без сообщения не даёт пустого тоста", async () => {
    await run(new Error(""))
    expect(toasts.error).toHaveBeenCalledWith(MUTATION_FALLBACK_MESSAGE)
  })

  it("локальный onError остаётся единственным тостом", async () => {
    await run({ message: "Нет права", data: { code: "FORBIDDEN" } }, true)
    expect(localHandler).toHaveBeenCalledTimes(1)
    expect(toasts.error).not.toHaveBeenCalled()
  })

  it("истёкшая сессия уводит на вход, даже когда локальный onError есть", async () => {
    const push = await run({ message: "Unauthorized", data: { code: "UNAUTHORIZED" } }, true)
    expect(push).toHaveBeenCalledWith("/sign-in")
    expect(toasts.error).not.toHaveBeenCalled()
  })

  it("обычный отказ на вход не уводит", async () => {
    const push = await run({ message: "Упала база", data: { code: "INTERNAL_SERVER_ERROR" } })
    expect(push).not.toHaveBeenCalled()
    expect(toasts.error).toHaveBeenCalledWith("Упала база")
  })
})
