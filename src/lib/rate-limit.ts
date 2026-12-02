/**
 * Фиксированное окно для грубого потока запросов — без новой зависимости.
 *
 * Зачем (план §4): `/api/webhooks/verso` не проходит через `proxy` (мэтчер
 * отсекает `/api`), его единственная защита — подпись, а проверка подписи
 * стоит HMAC по телу; `/api/trpc/*` до проверки сессии делает чтение БД в
 * `createContext`. Без потолка такой поток оплачивается ресурсами сервера.
 *
 * Ограничение, которое нельзя забывать: ключ — адрес из `x-forwarded-for`,
 * а его клиент пишет сам. Это потолок для одного источника, а не
 * аутентификация и не защита от того, кто умеет подставлять заголовок;
 * за ним по-прежнему стоят подпись вебхука и `requireUser` в tRPC.
 * Карта конечна (см. `MAX_KEYS`), поэтому подделанные адреса не раздувают
 * память процесса.
 */

export type RateWindow = { limit: number; windowMs: number }

export type RateVerdict = {
  allowed: boolean
  remaining: number
  retryAfterMs: number
}

/** Потолок числа адресов в памяти: дальше старые окна вытесняются. */
export const MAX_KEYS = 2000

/**
 * Окна. Вебхук: легитимный verso отправляет один POST на отправку формы,
 * 30/мин — запас на пакетную доставку и ретраи.
 *
 * tRPC — потолок для потока, а не бюджет интерфейса; число взято из замера
 * живого обхода (`.evidence/corvid-w5/measure-trpc.json`, авторизованная
 * сессия, 13 разделов подряд): 14 HTTP-запросов и 35 процедур за 14,1 с,
 * то есть ~60 запросов/мин при листании без пауз. На раздел приходится 1–2
 * запроса, потому что batch-линк собирает процедуры в один URL — процедуры
 * считаются внутри запроса и лимитом не различаются. 1200/мин = двадцаткратный
 * запас поверх самого жадного человеческого темпа, поэтому окно отсекает
 * именно поток, а не работу.
 */
export const WEBHOOK_WINDOW: RateWindow = { limit: 30, windowMs: 60_000 }
export const TRPC_WINDOW: RateWindow = { limit: 1200, windowMs: 60_000 }

export const RATE_LIMIT_MESSAGE = "Слишком много запросов. Подождите немного"

const buckets = new Map<string, { count: number; resetAt: number }>()

/**
 * Ключ клиента по адресу. Первый элемент `x-forwarded-for` — ближайший к нам.
 * Принимает `Headers`, а не `Request`: в tRPC-контексте заголовки достаются из
 * `next/headers`, где объекта Request нет.
 */
export function clientKey(headers: { get(name: string): string | null }): string {
  const fwd = headers.get("x-forwarded-for")
  if (fwd) {
    const first = fwd.split(",")[0]?.trim()
    if (first) return first
  }
  return headers.get("x-real-ip") ?? "unknown"
}

export function consume(scope: string, key: string, window: RateWindow, now = Date.now()): RateVerdict {
  const id = `${scope}|${key}`
  const hit = buckets.get(id)

  if (!hit || now >= hit.resetAt) {
    evictIfNeeded(now)
    buckets.set(id, { count: 1, resetAt: now + window.windowMs })
    return { allowed: true, remaining: Math.max(0, window.limit - 1), retryAfterMs: 0 }
  }

  hit.count += 1
  const retryAfterMs = Math.max(0, hit.resetAt - now)
  return {
    allowed: hit.count <= window.limit,
    remaining: Math.max(0, window.limit - hit.count),
    retryAfterMs,
  }
}

function evictIfNeeded(now: number) {
  if (buckets.size < MAX_KEYS) return
  for (const [id, bucket] of buckets) {
    if (now >= bucket.resetAt) buckets.delete(id)
  }
  // Мусора нет, а места всё равно нет: вытесняем самое старое окно. Map
  // хранит порядок вставки, поэтому первый ключ — старейший незакрытый.
  while (buckets.size >= MAX_KEYS) {
    const oldest = buckets.keys().next()
    if (oldest.done) break
    buckets.delete(oldest.value)
  }
}

export function resetRateLimits(): void {
  buckets.clear()
}

/** Для тестов и диагностики: сколько адресов сейчас живёт в памяти. */
export function trackedKeyCount(): number {
  return buckets.size
}
