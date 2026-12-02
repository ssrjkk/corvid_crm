"use client"

import { Button } from "@/components/ui/button"
import { TriangleAlert } from "lucide-react"

/**
 * Единственный рендер состояния «запрос не выполнен». Пустая база и ошибка
 * сервера — разные вещи: без этого блока страница печатает ноль или «нет
 * данных», и пользователь чинит не то (см. tests/unit/no-unhandled-query-errors).
 * Текст строится из subject, чтобы гейт-тест проверял дословную фразу.
 */
export function QueryError({
  subject,
  detail,
  onRetry,
  className = "",
}: {
  subject: string
  detail?: string
  onRetry?: () => void
  className?: string
}) {
  return (
    <div
      role="alert"
      className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 ${className}`}
    >
      <div className="flex min-w-0 items-start gap-2">
        <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden />
        <div className="min-w-0">
          <p className="text-sm font-medium text-destructive">Не удалось загрузить {subject}</p>
          <p className="text-xs text-muted-foreground">
            {detail ?? "Данные не получены — показанное ниже не является пустой базой."}
          </p>
        </div>
      </div>
      {onRetry && (
        <Button size="sm" variant="outline" onClick={onRetry}>
          Повторить
        </Button>
      )}
    </div>
  )
}
