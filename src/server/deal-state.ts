import { DealStatus, type StageKind } from "@/generated/prisma/client"

/**
 * Состояние сделки, выведенное из типа её этапа (W9).
 *
 * `StageKind` и `DealStatus` совпадают значениями (OPEN/WON/LOST), но это
 * совпадение зафиксировано здесь, а не в каждом вызывающем: сделка, созданная
 * из заявки, и сделка, переставленная на другой этап, обязаны получить один и
 * тот же `status`/`closedAt`. Второй экземпляр этой формулы уже приводил к
 * рассинхрону — WON-этап при OPEN-сделке.
 *
 * `previous` сохраняет дату закрытия: повторная запись того же терминального
 * состояния не должна сдвигать `closedAt`. Переход OPEN → WON/LOST ставит
 * новую дату, возврат в OPEN обнуляет её.
 */
export function stateForStage(
  kind: StageKind | null,
  previous?: { status: DealStatus; closedAt: Date | null },
): { status: DealStatus; closedAt: Date | null } {
  const status = kind ?? DealStatus.OPEN
  return {
    status,
    closedAt:
      status === DealStatus.OPEN
        ? null
        : previous?.status === status
          ? previous.closedAt
          : new Date(),
  }
}
