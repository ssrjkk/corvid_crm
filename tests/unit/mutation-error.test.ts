import { describe, expect, it } from "vitest"
import {
  MUTATION_FALLBACK_MESSAGE,
  decideMutationError,
} from "@/lib/trpc/mutation-error"

/**
 * Волна F «молчаливые мутации». Единственный слой, который решает, что делать с
 * отказом мутации; провайдер только исполняет решение. Проверка — на живых
 * формах (`tests/app/*`), здесь — на всех ветках выбора.
 */

function trpcError(message: string, code?: string) {
  return { message, data: code ? { code } : {} }
}

describe("decideMutationError", () => {
  it("серверное русское сообщение показывается как есть", () => {
    expect(
      decideMutationError(trpcError("Задача уже изменена. Откройте её заново", "CONFLICT"), false)
    ).toEqual({ kind: "toast", message: "Задача уже изменена. Откройте её заново" })
  })

  it("истёкшая сессия уводит на вход, даже если у вызова есть свой onError", () => {
    expect(decideMutationError(trpcError("Unauthorized", "UNAUTHORIZED"), true)).toEqual({
      kind: "redirect",
    })
    expect(decideMutationError(trpcError("Unauthorized", "UNAUTHORIZED"), false)).toEqual({
      kind: "redirect",
    })
  })

  it("чужая ошибка не отправляет на вход", () => {
    expect(decideMutationError(trpcError("Нет права", "FORBIDDEN"), false)).toEqual({
      kind: "toast",
      message: "Нет права",
    })
  })

  it("локальный onError уже показал причину — второй тост не нужен", () => {
    expect(decideMutationError(trpcError("Нет права", "FORBIDDEN"), true)).toEqual({
      kind: "silent",
    })
  })

  it.each([
    ["пустое сообщение", trpcError("   ", "INTERNAL_SERVER_ERROR")],
    ["сообщение без данных", { message: "" }],
    ["совсем без сообщения", { data: { code: "INTERNAL_SERVER_ERROR" } }],
    ["строка вместо объекта", "Network request failed"],
    ["null", null],
    ["undefined", undefined],
  ])("%s — честный фолбэк вместо пустого тоста", (_label, error) => {
    expect(decideMutationError(error, false)).toEqual({
      kind: "toast",
      message: MUTATION_FALLBACK_MESSAGE,
    })
  })

  it("числовой http-код не подменяет строковый код tRPC", () => {
    // `transformResult` клиента требует числовой `code` в теле; он не должен
    // читаться как имя ошибки.
    expect(decideMutationError({ message: "Сервер недоступен", data: { code: 500 } }, false)).toEqual({
      kind: "toast",
      message: "Сервер недоступен",
    })
  })
})
