import {
  Activity,
  Building2,
  CalendarDays,
  CheckSquare,
  FolderKanban,
  Handshake,
  Inbox,
  KanbanSquare,
  LayoutDashboard,
  ListTodo,
  ReceiptText,
  Settings,
  Users,
} from "lucide-react"

/**
 * Единственный источник навигации и названий разделов.
 *
 * До этого `navGroups` жил только внутри `sidebar-nav.tsx`, и границе ошибки
 * `(dashboard)/error.tsx` приходилось либо дублировать подписи (нарушение
 * «маппинг один раз» из SKILL.md), либо показывать «Что-то сломалось» без
 * названия раздела — то есть ровно тот дефект, ради которого волна 3 и делалась.
 * Теперь подписи берутся отсюда же, откуда и пункты меню: расхождение
 * невозможно, а покрывающий гейт требует, чтобы каждый сегмент
 * `src/app/(dashboard)` находился в этом списке.
 */
export const navGroups = [
  {
    label: "Обзор",
    items: [{ href: "/dashboard", label: "Дашборд", icon: LayoutDashboard }],
  },
  {
    label: "Продажи",
    items: [
      { href: "/pipeline", label: "Воронка", icon: KanbanSquare },
      { href: "/deals", label: "Сделки", icon: Handshake },
      { href: "/leads", label: "Заявки", icon: Inbox },
      { href: "/invoices", label: "Счета", icon: ReceiptText },
    ],
  },
  {
    label: "Клиенты",
    items: [
      { href: "/contacts", label: "Контакты", icon: Users },
      { href: "/companies", label: "Компании", icon: Building2 },
      { href: "/activities", label: "Активности", icon: Activity },
    ],
  },
  {
    label: "Работа",
    items: [
      { href: "/tasks", label: "Задачи", icon: CheckSquare },
      { href: "/tasks/board", label: "Доска задач", icon: ListTodo },
      { href: "/calendar", label: "Календарь", icon: CalendarDays },
      { href: "/projects", label: "Проекты", icon: FolderKanban },
    ],
  },
  {
    label: "Система",
    items: [{ href: "/settings", label: "Настройки", icon: Settings }],
  },
]

export const navItems = navGroups.flatMap((group) => group.items)

/**
 * Подпись раздела по адресу: берётся самый длинный совпавший префикс, чтобы
 * `/deals/abc` относился к «Сделкам», а `/tasks/board` — к «Доске задач»,
 * а не к «Задачам». Тот же принцип, что и подсветка активного пункта в сайдбаре.
 */
export function sectionLabelFor(pathname: string | null): string | null {
  if (!pathname) return null
  const hit = navItems
    .filter((item) => pathname === item.href || pathname.startsWith(item.href + "/"))
    .sort((a, b) => b.href.length - a.href.length)[0]
  return hit?.label ?? null
}

/**
 * Заголовок вкладки браузера для раздела — тот же источник, что и подпись
 * пункта меню, поэтому переименование пункта не оставляет вкладку с прежним
 * названием.
 *
 * Отдельная функция, а не `sectionLabelFor(...)!`: у того значение может быть
 * `null` (адрес вне меню), а у метаданных заголовка null-варианта нет —
 * молча передать `undefined` означало бы вернуть наследуемый заголовок
 * лендинга на приватной странице.
 */
export function navTitle(href: string): string {
  const label = sectionLabelFor(href)
  if (!label) throw new Error(`navTitle: адреса ${href} нет в navGroups`)
  return label
}

/**
 * Хвост заголовка вкладки.
 *
 * Нужен только вложенным разделам (`/tasks/board`): `title.template` живёт в
 * корневом макете и перестаёт действовать ниже того макета, который задал
 * `title` строкой — у «Задач» свой заголовок, поэтому «Доска задач» попадала
 * вкладки без бренда. Гейт `tests/unit/route-titles.test.ts` сверяет эту
 * литеру с шаблоном корневого макета, чтобы два способа собрать заголовок не
 * разъехались.
 */
export const TAB_SUFFIX = " · Corvid CRM"

/** Заголовок вкладки для вложенного адреса: название раздела плюс хвост. */
export function tabTitle(href: string): string {
  return navTitle(href) + TAB_SUFFIX
}
