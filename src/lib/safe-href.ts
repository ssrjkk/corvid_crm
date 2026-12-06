/**
 * href для адреса сайта, введённого пользователем (компания, контакт).
 *
 * Поле намеренно принимает голое доменное имя: `websiteSchema`
 * (src/server/validation.ts:117) пишет ««grafit.studio» валиден» и не проверяет
 * схему. В исходном виде такая строка в <a href> — относительная ссылка, и
 * замер ../.evidence/corvid-ui/href-resolve-probe.json дал
 * «grafit.studio» → http://localhost:3000/grafit.studio: клик уводит не на сайт
 * клиента, а в несуществующий маршрут приложения.
 *
 * Тот же замер про остальные формы ввода:
 *   «//evil.example/x»               → http://evil.example/x   (уход с сайта)
 *   «data:text/html,<script>…»       → остаётся в href как есть
 *   «javascript:alert(1)»            → вырезает сам React 19
 *     («javascript:throw new Error('React has blocked a javascript: URL as a
 *     security precaution.')», см. js-href-probe.json) — то есть XSS-вектора
 *     здесь нет, но узел всё равно кликабелен и бросает ошибку во вкладке.
 *
 * Поэтому: http/https пропускаем, голому домену и //x дописываем https, остальное
 * → null. null — это «показать значение, но не делать его ссылкой», а не
 * «спрятать»: вызывающий обязан отрендерить текст (см. <WebsiteLink>).
 */

const ALLOWED_PROTOCOLS = new Set(["http:", "https:"])

/** «grafit.studio», «example.com/path», «пример.рф» — хост без схемы, но с точкой. */
const BARE_HOST = /^[a-z0-9а-яё-]+(\.[a-z0-9а-яё-]+)+(\/[^\s]*)?$/i

/**
 * Предельный случай protocol-relative — «//»: без хоста парсер бросает
 * ERR_INVALID_URL. Функция обязана возвращать null, а не бросать: вызывающий
 * рендерит результат на сервере, и исключение из <WebsiteLink> уводило whole
 * страницу списка в error boundary (HTTP остаётся 200, строк нет).
 */
function parseUrl(url: string): URL | null {
  try {
    return new URL(url)
  } catch {
    return null
  }
}

/** Адрес без хоста («//», «https://») — не адрес, а текст. */
function hrefWithHost(parsed: URL | null): string | null {
  return parsed && parsed.hostname ? parsed.href : null
}

export function safeExternalHref(value: string | null | undefined): string | null {
  const raw = value?.trim()
  if (!raw) return null

  // Protocol-relative: браузер резолвит в текущий протокол, то есть с http-
  // страницы уводит на http:// даже когда сайт клиента отдаёт https.
  if (raw.startsWith("//")) return hrefWithHost(parseUrl(`https:${raw}`))

  const parsed = parseUrl(raw)
  if (parsed) return ALLOWED_PROTOCOLS.has(parsed.protocol) ? parsed.href : null

  // Обе ветки проходят через URL: «grafit.studio» и «https://grafit.studio»
  // обязаны давать один href, а не два написания одного адреса.
  return BARE_HOST.test(raw) ? hrefWithHost(parseUrl(`https://${raw}`)) : null
}
