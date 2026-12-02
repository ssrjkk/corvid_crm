"use client"

import { useEffect } from "react"
import { RotateCcw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card"

/**
 * Граница ошибок вне дашборда (визитка, вход, 404): краш рендера вместо белого
 * экрана даёт брендированную карточку с кнопкой повтора. Внутри дашборда её
 * перехватывает более близкая `(dashboard)/error.tsx`, которая называет раздел.
 *
 * `retry`, а не `reset`: в Next 16 `reset` перерисовывает детей без перезапроса
 * содержимого, поэтому подпись «Попробовать снова» была бы обманкой.
 */
export default function GlobalError({
  error,
  retry,
}: {
  error: Error & { digest?: string }
  retry: () => void
}) {
  useEffect(() => {
    // В консоль — полный стек для отладки; пользователю — только человеческий текст.
    console.error(error)
  }, [error])

  return (
    <main className="container mx-auto flex max-w-7xl flex-1 items-center justify-center p-6">
      <Card className="w-full max-w-md text-center">
        <CardHeader>
          <h1 className="font-heading text-xl font-semibold">Что-то сломалось</h1>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            Ошибка на стороне приложения, не в ваших данных. Попробуйте снова — если не
            поможет, перезагрузите страницу.
          </p>
        </CardContent>
        <CardFooter className="justify-center">
          <Button onClick={retry}>
            <RotateCcw className="mr-2 h-4 w-4" />
            Попробовать снова
          </Button>
        </CardFooter>
      </Card>
    </main>
  )
}
