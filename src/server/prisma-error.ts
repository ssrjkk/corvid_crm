import { TRPCError } from "@trpc/server"

type TrpcErrorCode = NonNullable<ConstructorParameters<typeof TRPCError>[0]["code"]>

/**
 * Коды Prisma → контракт tRPC.
 *
 * Живой замер (`POST /api/trpc/deals.update` с несуществующим id, production
 * сборка) давал `INTERNAL_SERVER_ERROR`/500 на шести путях сразу:
 * deals.update, deals.delete, companies.update, tasks.create с чужим dealId,
 * activities.create с чужим dealId, invoices.updateStatus. 500 означает
 * «попробуй ещё раз», хотя повтор ничего не меняет — запись удалена, а UI на
 * этом коде показывает «Внутренняя ошибка сервера».
 *
 * Опознаём ошибку по полю `code` — duck-typing как в src/server/invoice-number.ts:33,
 * чтобы не зависеть от класса и версии Prisma. Белый список ниже обязателен: у
 * TRPCError тоже есть поле `code`, и без списка маппер переписывал бы уже
 * готовые контракты процедур.
 *
 * P2002 (уникальность) маппится на CONFLICT для тех мест, где дубликат не
 * обработан явно; обработанные места (счётчик номеров счетов, роли, поля)
 * ловят его внутри резолвера и до middleware не доносят.
 */
const MAPPED: Record<string, { code: TrpcErrorCode; message: string }> = {
  P2025: {
    code: "NOT_FOUND",
    message: "Записи уже нет — вероятно, её удалили в другой вкладке. Обновите страницу.",
  },
  P2003: {
    code: "BAD_REQUEST",
    message: "Связанная запись не найдена — она могла быть удалена. Обновите страницу.",
  },
  P2014: {
    code: "BAD_REQUEST",
    message: "Действие нарушает связь между записями.",
  },
  P2002: {
    code: "CONFLICT",
    message: "Такая запись уже существует.",
  },
}

const KNOWN_CODES = new Set(Object.keys(MAPPED))

/**
 * Известный код Prisma или null. У TRPCError(INTERNAL_SERVER_ERROR) код живёт в
 * `cause`: tRPC оборачивает всё, что бросил резолвер, ещё до того как ошибка
 * доходит до middleware (проверено прогоном: `terr.code = INTERNAL_SERVER_ERROR`,
 * `terr.cause = PrismaClientKnownRequestError P2025`), поэтому без разбора
 * причины маппер не срабатывал бы ни на одном реальном пути.
 */
function prismaCode(error: unknown): string | null {
  const candidate = error as { code?: unknown; cause?: { code?: unknown } } | null | undefined
  const own = typeof candidate?.code === "string" ? candidate.code : null
  if (own !== null && KNOWN_CODES.has(own)) return own
  if (own !== "INTERNAL_SERVER_ERROR") return null
  const cause = typeof candidate?.cause?.code === "string" ? candidate.cause.code : null
  return cause !== null && KNOWN_CODES.has(cause) ? cause : null
}

export function prismaErrorToTRPC(error: unknown): TRPCError | null {
  const code = prismaCode(error)
  if (!code) return null
  const mapped = MAPPED[code]
  // Неизвестный P-код не трогаем: он обязан остаться INTERNAL и попасть в лог
  // (errorFormatter в src/server/trpc.ts), иначе диагностика пропадает молча.
  return new TRPCError({ ...mapped, cause: error })
}
