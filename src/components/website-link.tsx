import { cn } from "@/lib/utils"
import { safeExternalHref } from "@/lib/safe-href"

/**
 * Сайт компании/контакта: ссылка, только если адрес действительно http(s).
 *
 * Без этого любой текст поля становится кликабельным, и относительные значения
 * («grafit.studio» — штатный ввод, см. @/lib/safe-href) уводят в маршрут
 * приложения, а «data:…» открываются во вкладке. Не-ссылка остаётся видимой:
 * значение не прячем и не обрезаем, просто не делаем из него кнопку.
 */
export function WebsiteLink({ website, className }: { website: string; className?: string }) {
  const href = safeExternalHref(website)
  const label = href && href !== website ? `${website} (откроется как ${href})` : website

  if (!href) {
    return (
      <span
        title="Не является ссылкой http(s) — введите адрес вида https://example.com"
        className={cn(
          "block min-w-0 break-all font-mono text-sm text-muted-foreground max-md:whitespace-normal",
          className,
        )}
      >
        {website}
      </span>
    )
  }

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={label}
      // Блок, а не inline: вызывающий код передаёт `truncate`, а `overflow:hidden`
      // и `text-overflow:ellipsis` к inline-боксу не применяются вовсе — остаётся
      // только `white-space:nowrap`, который запрещает перенос. Инлайн-ссылка с
      // длинным адресом распирала карточку: на 360px замер даёт rect 353px при
      // доступных 302px и documentElement.scrollWidth 394 (гейт crm.spec.ts:10
      // поймал это как регресс). У блока те же классы работают как задумано.
      //
      // Подчёркивание в покое, а не на ховере: замер link-affordance-probe.json
      // дал у ссылки lab(14.08) и у не-ссылки lab(41.93) при
      // text-decoration: none у обеих — то есть кликабельность отличалась только
      // цветом (WCAG 1.4.1). На карточке, где рядом лежит такой же серый текст,
      // этого мало: без подчёркивания пользователь не узнает, ведёт ли адрес
      // куда-то, пока не наведёт курсор.
      className={cn(
        "block min-w-0 break-all font-mono text-sm text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary max-md:whitespace-normal max-md:py-3",
        className,
      )}
    >
      {website}
    </a>
  )
}
