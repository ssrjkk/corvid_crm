import { isIP } from "node:net"

/**
 * Фиксированные окна до HMAC вебхука и чтения сессии tRPC.
 * Это локальный бюджет процесса, не аутентификация и не общий лимит реплик.
 * Заголовки адреса не доверены без явной настройки прокси. Глобальные окна
 * хранятся отдельно: перебор ключей не вытесняет бюджет всего процесса.
 */
export type RateWindow = { limit: number; windowMs: number }

export type RateVerdict = {
  allowed: boolean
  remaining: number
  retryAfterMs: number
}

type Bucket = { count: number; resetAt: number }

/** Потолок числа адресов в памяти: дальше старые окна вытесняются. */
export const MAX_KEYS = 2000

/** Вебхук: 30 доставок/мин на ключ и 200/мин на весь процесс. */
export const WEBHOOK_WINDOW: RateWindow = { limit: 30, windowMs: 60_000 }
export const WEBHOOK_GLOBAL_WINDOW: RateWindow = { limit: 200, windowMs: 60_000 }

/**
 * tRPC: 1200 процедур/мин на ключ, 6000/мин на процесс. Каждая процедура
 * batch-запроса расходует бюджет (минимум 1 на запрос), а не весь batch за 1.
 * Для сравнения: обход 13 разделов — 35 процедур за 14,1 с
 * (`.evidence/corvid-w5/measure-trpc.json`); обычные UI-batch не отключены.
 */
export const TRPC_WINDOW: RateWindow = { limit: 1200, windowMs: 60_000 }
export const TRPC_GLOBAL_WINDOW: RateWindow = { limit: 6000, windowMs: 60_000 }

export const RATE_LIMIT_MESSAGE = "Слишком много запросов. Подождите немного"

/**
 * Попытки смены собственного пароля: ключ — id пользователя, а не адрес.
 * Украденная сессия не должна перебирать текущий пароль; успешная смена
 * сбрасывает окно (`resetKey`), чтобы честный пользователь не копил отказы.
 */
export const PASSWORD_WINDOW: RateWindow = { limit: 5, windowMs: 5 * 60_000 }

const buckets = new Map<string, Bucket>()
// Только два фиксированных scope + ключ "*" попадают сюда, не клиентские ключи.
const globalBuckets = new Map<string, Bucket>()

/**
 * TRUSTED_PROXY_IP_HEADER — opt-in: только x-real-ip или x-forwarded-for.
 * Настраивать лишь за доверенным прокси, исключив прямой доступ к приложению.
 * Прокси должен перезаписывать x-real-ip либо дописывать реальный адрес справа
 * в x-forwarded-for. Без настройки (или без корректного адреса) все запросы
 * имеют ключ unknown.
 *
 * Функция — единственный источник этой политики: `@/lib/auth` строит по ней же
 * список заголовков для лимитера входа, чтобы «что считается адресом» не
 * разъехалось между tRPC и better-auth.
 */
export function trustedProxyIpHeader(): string | null {
  const header = process.env.TRUSTED_PROXY_IP_HEADER
  if (!header) return null
  if (header !== "x-real-ip" && header !== "x-forwarded-for") {
    throw new Error("TRUSTED_PROXY_IP_HEADER: допустимы только x-real-ip или x-forwarded-for")
  }
  return header
}

export function clientKey(headers: { get(name: string): string | null }): string {
  const header = trustedProxyIpHeader()
  if (!header) return "unknown"

  const value = headers.get(header)
  const address = header === "x-forwarded-for"
    ? value?.split(",").map((hop) => hop.trim()).filter(Boolean).pop()
    : value?.trim()
  return address && isIP(address) ? address : "unknown"
}

/** cost — число процедур tRPC; вебхук по-прежнему расходует одну единицу. */
export function consume(
  scope: string,
  key: string,
  window: RateWindow,
  now = Date.now(),
  cost = 1,
): RateVerdict {
  if (!Number.isSafeInteger(cost) || cost < 1) {
    throw new RangeError("Стоимость запроса должна быть положительным целым числом")
  }

  const id = `${scope}|${key}`
  const isGlobal = key === "*" && (scope === "trpc:global" || scope === "webhook-verso:global")
  const store = isGlobal ? globalBuckets : buckets
  let hit = store.get(id)

  if (!hit || now >= hit.resetAt) {
    if (!isGlobal) evictIfNeeded(now)
    hit = { count: 0, resetAt: now + window.windowMs }
    store.set(id, hit)
  }

  // Отказы тоже расходуют окно. Насыщение счётчика исключает его переполнение.
  hit.count = Math.min(window.limit + 1, hit.count + cost)
  const allowed = hit.count <= window.limit
  return {
    allowed,
    remaining: Math.max(0, window.limit - hit.count),
    retryAfterMs: allowed ? 0 : Math.max(0, hit.resetAt - now),
  }
}

function evictIfNeeded(now: number) {
  if (buckets.size < MAX_KEYS) return
  for (const [id, bucket] of buckets) {
    if (now >= bucket.resetAt) buckets.delete(id)
  }
  // Map хранит порядок вставки. Глобальные окна в этой карте не живут.
  while (buckets.size >= MAX_KEYS) {
    const oldest = buckets.keys().next()
    if (oldest.done) break
    buckets.delete(oldest.value)
  }
}

export function resetRateLimits(): void {
  buckets.clear()
  globalBuckets.clear()
}

/** Сброс окна одного ключа: успешная операция не должна копить прошлые отказы. */
export function resetKey(scope: string, key: string): void {
  buckets.delete(`${scope}|${key}`)
}

/** Для тестов и диагностики: сколько клиентских ключей сейчас живёт в памяти. */
export function trackedKeyCount(): number {
  return buckets.size
}
