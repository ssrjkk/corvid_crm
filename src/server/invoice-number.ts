/**
 * Формат номера счёта и разбор legacy-номеров.
 *
 * Порядок выдаёт постоянный счётчик `InvoiceSequence` (см. invoices.create):
 * максимум существующих номеров подтягивается в ту же транзакцию только как
 * пол для строк, вставленных мимо счётчика (демо, прямые правки БД). Сам по
 * себе максимум не защищает от повторной выдачи удалённого номера.
 */

/**
 * Разбирает номер вида INV-0042; всё остальное — 0. Строгость без `trim`
 * совпадает с SQL-предикатом в invoices.create (`SUBSTR ... NOT GLOB
 * '*[^0-9]*'`): расхождение означало бы «агрегат быстрее, но про другую
 * семантику», а именно равенство двух максимумов проверяет scale-тест.
 */
export function parseInvoiceSequence(number: string): number {
  const match = /^INV-([0-9]+)$/.exec(number)
  if (!match) return 0
  const parsed = Number.parseInt(match[1], 10)
  return Number.isSafeInteger(parsed) ? parsed : 0
}

/** Форматирует порядковый номер: 1 → INV-0001, 10000 → INV-10000. */
export function formatInvoiceNumber(sequence: number | bigint): string {
  return `INV-${String(sequence).padStart(4, "0")}`
}

/**
 * Уникальное нарушение Prisma (P2002), определяемое без импорта класса
 * ошибки (duck-typing по полю code) — устойчиво к версии Prisma.
 */
export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2002"
  )
}
