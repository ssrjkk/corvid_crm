"use client"

import { useEffect } from "react"
import { usePathname } from "next/navigation"
import { RotateCcw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card"
import { sectionLabelFor } from "@/lib/nav"

/**
 * Граница ошибок дашборда. До неё любой краш страницы падал в корневой
 * `src/app/error.tsx` с текстом «Что-то сломалось» — непонятно, где именно
 * сломалось и что именно потеряно. Подпись раздела берётся из `navGroups`
 * (`src/lib/nav.ts`), то есть из того же источника, что и пункты сайдбара:
 * название границы не может разъехаться с меню.
 *
 * `retry`, а не `reset`: Next 16 документирует `reset` как перерисовку детей
 * БЕЗ перезапроса содержимого
 * (`node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/error.md`).
 * Замер живого билда (02.12.2026, `/invoices/<id>` с испорченным ответом) уточняет,
 * чего от кнопки ждать нельзя: клик `retry` не сделал ни одного запроса к
 * `/api/trpc/` — кэш React Query живёт в лэйауте ВЫШЕ границы и держит данные
 * `staleTime` 30 s, поэтому перезапроса списков кнопка не гарантирует. Отсюда и
 * вторая подсказка в тексте: «если не поможет, перезагрузите страницу» — после
 * перезагрузки страница вернулась к «Счёт INV-0001».
 */
export default function DashboardError({
  error,
  retry,
}: {
  error: Error & { digest?: string }
  retry: () => void
}) {
  const pathname = usePathname()

  useEffect(() => {
    // В консоль — полный стек для отладки; пользователю — только человеческий текст.
    console.error(error)
  }, [error])

  const section = sectionLabelFor(pathname ?? null)
  const digest = error?.digest

  return (
    <div className="flex min-h-[50vh] items-center justify-center py-10">
      <Card className="w-full max-w-md text-center">
        <CardHeader>
          <h1 className="font-heading text-xl font-semibold">
            {section ? `Не удалось открыть раздел «${section}»` : "Не удалось открыть страницу"}
          </h1>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            Ошибка на стороне приложения, не в ваших данных. Попробуйте снова — если не поможет,
            перезагрузите страницу.
          </p>
          {digest && (
            <p className="mt-2 font-mono text-xs text-muted-foreground">Код ошибки: {digest}</p>
          )}
        </CardContent>
        <CardFooter className="justify-center">
          <Button onClick={retry}>
            <RotateCcw className="mr-2 h-4 w-4" />
            Попробовать снова
          </Button>
        </CardFooter>
      </Card>
    </div>
  )
}
