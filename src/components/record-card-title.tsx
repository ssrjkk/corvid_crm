import Link from "next/link"
import { CardTitle } from "@/components/ui/card"
import { cn } from "@/lib/utils"

/**
 * Заголовок записи в списке (сделка, компания, контакт, проект, задача, активность).
 *
 * Отдельный компонент, а не классы на каждой странице, по двум причинам:
 *
 * 1. Типографика. `CardTitle` несёт брендовый Unbounded — он нужен разделам
 *    («Воронка продаж», «Основная информация»), но не данным: в Unbounded 18px
 *    длинное название занимало 5 строк и перетягивало карточку по высоте (#169).
 *    Контракт V35 резервирует brand-шрифт за заголовками разделов.
 * 2. Переполнение. Замер 01.12.2026 на собранном артефакте: на /deals и /projects
 *    карточка 315px при содержимом 730–758px, правый край текста 1011–1039px
 *    при крае карточки 595px — заголовок ложился поверх соседней карточки.
 *    `break-words` этому не мешает: `overflow-wrap: break-word` не участвует в
 *    расчёте min-content, поэтому grid-трек `1fr` = `minmax(auto, 1fr)`
 *    растягивается под неделимым словом. `anywhere` — участвует (на /companies
 *    и /contacts с ним переполнения нет: 313px при 315px).
 *
 * `title` обязателен: текст ограничен двумя строками, полное значение должно
 * оставаться доступным на ховере и в поле имени ссылки.
 *
 * Тап-отступ живёт на обёртке, а НЕ на зажатом элементе: `line-clamp` режет
 * геометрию по padding-edge, поэтому `py` у самого `-webkit-line-clamp`-бокса
 * открывает следующую строку внутри его же высоты (замер 01.12.2026,
 * геометрия на собранном дереве: clamp=2, напечатано 4–5 строк, 1–2 ниже бокса —
 * текст ложился на бейдж «Открыта»).
 */
export function RecordCardTitle({
  text,
  href,
  icon,
  className,
}: {
  text: string;
  href?: string;
  icon?: React.ReactNode;
  className?: string;
}) {
  const body = "line-clamp-2 min-w-0 font-semibold [overflow-wrap:anywhere]";
  const touch = "block min-w-0 max-md:py-3";

  return (
    <CardTitle className={cn("min-w-0 font-sans text-base leading-snug", icon && "flex items-start gap-2", className)}>
      {icon}
      {href ? (
        <Link href={href} title={text} className={touch}>
          <span className={cn(body, "hover:underline")}>{text}</span>
        </Link>
      ) : (
        <span title={text} className={touch}>
          <span className={body}>{text}</span>
        </span>
      )}
    </CardTitle>
  )
}
