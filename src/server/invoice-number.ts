/**
 * Генерация номера счёта, устойчивая к гонке и к удалению (V26/V39).
 *
 * Номер — максимальный существующий суффикс + 1, а НЕ count + 1: после
 * удаления INV-0002 при существующем INV-0003 count давал INV-0003 и
 * гарантированный UNIQUE-конфликт. Два одновременных create всё ещё могут
 * прочитать одинаковый максимум → P2002 → ретрай с пересчётом (SQLite
 * сериализует запись).
 */

/** Разбирает номер вида INV-0042. Нестандартный номер не участвует в максимуме. */
export function parseInvoiceSequence(number: string): number {
  const match = /^INV-(\d+)$/.exec(number.trim())
  if (!match) return 0
  const parsed = Number.parseInt(match[1], 10)
  return Number.isSafeInteger(parsed) ? parsed : 0
}

/** Форматирует порядковый номер: 1 → INV-0001, 10000 → INV-10000. */
export function formatInvoiceNumber(sequence: number): string {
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

/**
 * Создаёт счёт с ретраем на гонке номера. `nextNumber` вызывается ЗАНОВО
 * на каждой попытке (пересчитывает максимум); `create` получает готовый номер.
 * Не-уникальные ошибки пробрасываются сразу, исчерпание попыток — последняя.
 */
export async function createInvoiceWithNumber<T>(
  attempts: number,
  nextNumber: () => Promise<string>,
  create: (number: string) => Promise<T>,
): Promise<T> {
  let lastError: unknown
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await create(await nextNumber())
    } catch (error) {
      lastError = error
      if (!isUniqueViolation(error)) throw error
    }
  }
  throw lastError
}
