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
