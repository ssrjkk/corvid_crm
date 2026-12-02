import { Card, CardContent, CardHeader } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"

/**
 * Скелет карточки записи. Повторяет фактическую сетку детальных страниц
 * (`space-y-6` → шапка → `grid gap-6 lg:grid-cols-3`: левая колонка карточек
 * занимает две трети, правая — треть), потому что текст «Загрузка сделки...»
 * вместо неё сдвигает весь экран при подмене состояния — см. чек-лист
 * `.agents/skills/corvid-design/SKILL.md`: фолбэк обязан выглядеть как итоговый блок.
 *
 * Замер по src/app/(dashboard)/.../[id]/...-detail.tsx. Слева: у сделки, компании и
 * проекта по 3 карточки, у контакта — 2; значит в фолбэке три, большинство за них.
 * Справа: у сделки, контакта и проекта по 2 карточки, у компании — третья
 * («Описание»), когда оно заполнено; значит их в фолбэке две, а не одна. Счёт —
 * единственное исключение: у него одна широкая карточка без боковой колонки, и для
 * него этот фолбэк приближение (шапка + карточки той же ширины), а не копия
 * геометрии. Второй скелет клонировал бы разметку ради одного экрана.
 */
export function DetailSkeleton({ caption }: { caption: string }) {
  return (
    <div className="space-y-6">
      <p className="sr-only">{caption}</p>
      <div className="flex flex-wrap items-center gap-3">
        <Skeleton className="h-9 w-9 shrink-0 rounded-md" />
        <div className="order-3 w-full min-w-0 sm:order-none sm:w-auto sm:flex-1">
          <Skeleton className="h-8 w-2/5 max-w-xs" />
          <Skeleton className="mt-2 h-4 w-32" />
        </div>
        <div className="ml-auto shrink-0 space-y-2 text-right sm:ml-0">
          <Skeleton className="ml-auto h-7 w-28" />
          <Skeleton className="ml-auto h-5 w-20 rounded-full" />
        </div>
      </div>
      <div className="grid min-w-0 gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <Card>
            <CardHeader>
              <Skeleton className="h-5 w-44" />
            </CardHeader>
            <CardContent className="space-y-3">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-4 w-1/2" />
              <div className="grid gap-3 sm:grid-cols-2">
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-16 w-full" />
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <Skeleton className="h-5 w-36" />
            </CardHeader>
            <CardContent className="space-y-3">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-4 w-1/3" />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <Skeleton className="h-5 w-40" />
            </CardHeader>
            <CardContent className="space-y-3">
              <Skeleton className="h-4 w-3/5" />
              <Skeleton className="h-4 w-2/5" />
            </CardContent>
          </Card>
        </div>
        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader>
              <Skeleton className="h-5 w-32" />
            </CardHeader>
            <CardContent className="space-y-3">
              <Skeleton className="h-4 w-3/5" />
              <Skeleton className="h-4 w-2/5" />
              <Skeleton className="h-4 w-1/2" />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <Skeleton className="h-5 w-28" />
            </CardHeader>
            <CardContent className="space-y-3">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-4 w-2/5" />
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  )
}
