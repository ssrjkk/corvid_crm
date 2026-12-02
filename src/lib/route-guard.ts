/**
 * Единственное место, где маршрут классифицируется как публичный.
 *
 * Логика fail-closed: защищено всё, чего нет в `PUBLIC_ROUTES` и в списках
 * публичных файлов ниже. Прежний
 * `src/proxy.ts` держал собственный список защищённых префиксов, и он уже
 * однажды отстал от диска — `/leads` в нём не было, поэтому гость видел
 * «Загрузка…» на странице заявок вместо редиректа. Список «кого пускать без
 * сессии» короче списка «кого не пускать» и меняется только вместе с новой
 * публичной страницей, а новую страницу внутри `(dashboard)` защищать не
 * нужно: она закрыта по умолчанию.
 *
 * Файл намеренно без `next/server` и без БД — вся проверка сессии живёт в
 * аргументе `hasSession`, поэтому матрица решений гейтится юнитом, а не браузером.
 */
export const PUBLIC_ROUTES = ["/", "/sign-in", "/sign-up"] as const

/** Страницы входа: с активной сессией туда не идут. */
export const AUTH_ROUTES = ["/sign-in", "/sign-up"] as const

/**
 * Публичные файлы: метаданные из `src/app` (robots, OG-превью, иконки) и
 * статика из `public/` (логотип, шрифты, скриншоты лендинга).
 *
 * Это не «забытая страница», а ресурс, который просят без сессии и часто не
 * браузер пользователя: поисковик читает `/robots.txt`, превью-боты тянут
 * `/opengraph-image`, а `<img src="/screenshots/pipeline.png">` на лендинге
 * превращается в битую картинку, если вместо него прилетает 307 на вход.
 * Замер 2026-12-02 до этого списка: `/robots.txt`, `/opengraph-image`,
 * `/icon.svg`, `/apple-icon.png`, `/corvid-logo.svg`, `/fonts/…`,
 * `/screenshots/…` — все семеро отдавали 307 гостю.
 *
 * Метаданные перечислены точными путями, для статики — каталог с косой чертой
 * на конце или точное имя файла, а адрес с «..» из-под префикса выходит (см.
 * `isPublicRoute`). Дрейф списка гейтит `tests/unit/route-guard.test.ts`: он
 * читает `public/` и корень `src/app`, поэтому новый файл без решения здесь
 * краснеет, а не отдаёт гостю 307.
 */
export const PUBLIC_METADATA_PATHS = [
  "/robots.txt",
  "/opengraph-image",
  "/icon.svg",
  "/apple-icon.png",
] as const

export const PUBLIC_ASSET_PREFIXES = ["/corvid-logo.svg", "/fonts/", "/screenshots/"] as const

export const SIGN_IN_PATH = "/sign-in"
export const DASHBOARD_PATH = "/dashboard"

export type GuardDecision =
  | { readonly action: "next" }
  | { readonly action: "redirect"; readonly to: string }

export function isPublicRoute(pathname: string): boolean {
  if ((PUBLIC_ROUTES as readonly string[]).includes(pathname)) return true
  if ((PUBLIC_METADATA_PATHS as readonly string[]).includes(pathname)) return true
  // «..» внутри адреса — уже не статика. Пусть такой путь уходит в общий случай
  // (защищён), а не в префикс `public/`: роутер нормализует его сам, но
  // граница не должна зависеть от того, сделала ли она это до или после proxy.
  if (pathname.includes("..")) return false
  return (PUBLIC_ASSET_PREFIXES as readonly string[]).some((prefix) =>
    prefix.endsWith("/") ? pathname.startsWith(prefix) : pathname === prefix
  )
}

export function decideGuard(pathname: string, hasSession: boolean): GuardDecision {
  if (isPublicRoute(pathname) && !(AUTH_ROUTES as readonly string[]).includes(pathname)) {
    return { action: "next" }
  }
  if ((AUTH_ROUTES as readonly string[]).includes(pathname)) {
    return hasSession ? { action: "redirect", to: DASHBOARD_PATH } : { action: "next" }
  }
  return hasSession ? { action: "next" } : { action: "redirect", to: SIGN_IN_PATH }
}
