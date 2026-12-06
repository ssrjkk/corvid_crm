"use client"

import { Button } from "@/components/ui/button"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { clampSkip } from "@/lib/list-limits"

/**
 * Навигация по страницам списка (W4). Показывает фактические границы того, что
 * приехало, и ОБЩЕЕ число подходящих записей: «Показаны 1–50 из 137» — это и
 * ответ на долг «счётчик списка обязан соответствовать показанному», и защита от
 * тихой подрезки. При одной странице блок не нужен: шапка списка уже честная.
 *
 * `skip` зажимается здесь же, а не только на странице: окно обязано быть
 * согласованным при любом вызывающем, иначе «Показаны 51–0 из 50» печатается
 * ровно в тот момент, когда список уже уехал за конец.
 *
 * Кнопки подписаны текстом («Назад»/«Вперёд»), иконки `aria-hidden` — иначе
 * краснеет WCAG 2.5.3 `label-content-name-mismatch` (урок волны 3).
 */
export function ListPagination({
  label,
  total,
  take,
  skip: rawSkip,
  onPage,
}: {
  label: string
  total: number
  take: number
  skip: number
  onPage: (skip: number) => void
}) {
  const skip = clampSkip(rawSkip, take, total)
  const pages = Math.max(Math.ceil(total / take), 1)
  const current = Math.floor(skip / take) + 1
  if (pages <= 1) return null

  const from = skip + 1
  const to = Math.min(skip + take, total)

  return (
    <nav
      aria-label={`Страницы: ${label}`}
      className="flex flex-wrap items-center justify-between gap-3 border-t pt-4"
    >
      <p className="text-sm text-muted-foreground">
        Показаны{" "}
        <span className="font-mono tabular-nums">
          {from}–{to}
        </span>{" "}
        из <span className="font-mono tabular-nums">{total}</span>
      </p>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onPage(Math.max(0, skip - take))}
          disabled={current <= 1}
        >
          <ChevronLeft className="mr-1 h-4 w-4" aria-hidden="true" />
          Назад
        </Button>
        <span className="font-mono text-sm text-muted-foreground tabular-nums">
          {current} / {pages}
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onPage(skip + take)}
          disabled={current >= pages}
        >
          Вперёд
          <ChevronRight className="ml-1 h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
    </nav>
  )
}
