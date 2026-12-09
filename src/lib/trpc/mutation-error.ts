/**
 * Глобальная сеть для ошибок мутаций (волна F).
 *
 * До неё тост об отказе показывал только тот вызов, у которого был свой
 * `onError`: `tasks.updateStatus`, `deals.updateStatus`, `deals.delete`,
 * `deals.updateStage` и `presets.applyPreset` ошибались молча. Пользователь
 * видел прежний статус строки и ничего больше: ни отказа, ни причины, ни
 * отката — тот же класс лжи, что «пустая база» вместо упавшего запроса (W1).
 *
 * Чистая функция, а не замыкание в провайдере: поведение проверяется тестом без
 * живого React, а провайдер остаётся единственной точкой, которая решает,
 * КАК показать принятое решение.
 */
export type MutationErrorDecision =
  | { kind: "redirect" }
  | { kind: "toast"; message: string }
  /** Локальный `onError` уже показал текст: второй тост на ту же ошибку лишний. */
  | { kind: "silent" }

export const MUTATION_FALLBACK_MESSAGE = "Действие не выполнено. Попробуйте ещё раз"

/** Сообщение tRPC приходит с сервера уже по-русски (см. `trpcToastMessage`). */
export function decideMutationError(
  error: unknown,
  hasLocalHandler: boolean,
): MutationErrorDecision {
  const shape = error as { message?: unknown; data?: { code?: unknown } } | null
  const code = typeof shape?.data?.code === "string" ? shape.data.code : undefined
  if (code === "UNAUTHORIZED") return { kind: "redirect" }
  if (hasLocalHandler) return { kind: "silent" }
  const message = typeof shape?.message === "string" ? shape.message.trim() : ""
  return { kind: "toast", message: message === "" ? MUTATION_FALLBACK_MESSAGE : message }
}
