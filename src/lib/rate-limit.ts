/**
 * Фиксированное окно для грубого потока запросов — без новой зависимости.
 *
 * Зачем (план §4): `/api/webhooks/verso` не проходит через `proxy` (мэтчер
 * отсекает `/api`), его единственная защита — подпись, а проверка подписи
 * стоит HMAC по телу; `/api/trpc/*` до проверки сессии делает чтение БД в
 * `createContext`. Без потолка такой поток оплачивается ресурсами сервера.
 *
 * Ограничение, которое нельзя забывать: адрес в заголовках подписывает чужая
 * сторона, и без доверенного прокси перед приложением это просто адрес, а не
 * личность. Поэтому у анонимных точек входа есть второе, глобальное окно
 * (`WEBHOOK_GLOBAL_WINDOW`): перебирая заголовок, атакующий перекладывает себя
 * между ключами, но ёмкость процесса не множит. За лимитером по-прежнему стоят
 * подпись вебхука и `requireUser` в tRPC.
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

/**
 * Второй потолок для вебхука — на всё приложение, независимо от адреса.
 * Пер-айпишное окно обходится заголовком (замер: 34 запроса с перебранным
 * `x-forwarded-for` не получили ни одного 429); это нельзя обойти без того,
 * чтобы просто слать меньше. 200/мин при легитимном трафике verso — один
 * POST на отправку формы с одного адреса, то есть десятикратный запас.
 */
export const WEBHOOK_GLOBAL_WINDOW: RateWindow = { limit: 200, windowMs: 60_000 }

export const RATE_LIMIT_MESSAGE = "Слишком много запросов. Подождите немного"

const buckets = new Map<string, { count: number; resetAt: number }>()

/**
 * Ключ клиента по адресу. Принимает `Headers`, а не `Request`: в tRPC-контексте
 * заголовки достаются из `next/headers`, где объекта Request нет.
 *
 * Из цепочки берётся ПОСЛЕДНИЙ непустой элемент, а не первый. Первый пишет сам
 * клиент, наш прокси только дописывает справа — на замере (34 POST на вебхук)
 * фиксированный адрес давал 4×429, а перебор `x-forwarded-for` не давал ни
 * одного отказа. Правый прыжок добавлен ближайшим к нам прокси, и перебрать его
 * бесплатно нельзя.
 *
 * `x-real-ip` приоритетнее цепочки: nginx выставляет его одиночным
 * `proxy_set_header X-Real-IP $remote_addr`, то есть значение не набор прыжков,
 * которое кто-то подписал.
 *
 * Оговорка, которую нельзя забыть: если приложения касается напрямую (прокси
 * нет), клиент пишет оба заголовка что угодно, и адрес как ключ бесполезен —
 * тогда потолок держит только глобальное окно (`GLOBAL_WINDOWS`).
 */
export function clientKey(headers: { get(name: string): string | null }): string {
  const real = headers.get("x-real-ip")?.trim()
  if (real) return real

  const fwd = headers.get("x-forwarded-for")
  if (fwd) {
    const hops = fwd.split(",").map((hop) => hop.trim()).filter(Boolean)
    const last = hops[hops.length - 1]
    if (last) return last
  }
  return "unknown"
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
