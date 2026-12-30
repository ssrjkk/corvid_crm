import { createHmac, timingSafeEqual } from "node:crypto"
import { LIMITS } from "@/server/validation"

/**
 * Разбор и проверка вебхука verso (form.submitted → Lead).
 *
 * Формат тела продиктован доставкой verso (у неё `deliverWebhook` в `src/lib/webhook.ts`):
 * `{"event":"…","data":{…}}`, подпись — `x-verso-sign: sha256=hmac(secret, body)`
 * над сырыми байтами тела, событие дублируется в `x-verso-event`. Ни конверт,
 * ни схема подписи здесь не изобретаются — только проверяются.
 *
 * Модуль чистый (без БД и сети): вся проверка переигрывается в unit-тестах,
 * а роут остаётся последовательностью «проверить → записать → уведомить».
 */

/** Потолок тела: intake-роут verso сам ограничен 64 КБ, здесь — трёхкратный запас. */
export const WEBHOOK_MAX_BODY_BYTES = 256 * 1024

/** Окно допустимого расхождения часов (§4.2: |now − ts| > 300000 → 401). */
export const WEBHOOK_MAX_SKEW_MS = 300_000

/** Столько же ключей, сколько принимает intake-роут verso. */
export const WEBHOOK_MAX_FIELDS = 80

export const SIGNATURE_PREFIX = "sha256="

const HEX_RE = /^[0-9a-f]{64}$/

/**
 * Отклонение по заявленному размеру — до чтения тела.
 *
 * Заголовок подделываем, поэтому это только экономия (не читать мегабайты),
 * а настоящая граница — `Buffer.byteLength` после `req.text()`. Пустое и
 * нечисловое значение дают `false`: отсутствие заголовка не считается атакой.
 */
export function declaredTooLarge(contentLength: string | null): boolean {
  const value = Number(contentLength)
  return Number.isFinite(value) && value > WEBHOOK_MAX_BODY_BYTES
}

export type VerifyResult = { ok: true } | { ok: false; reason: string }

/**
 * Чтение тела с потолком по ФАКТИЧЕСКИМ байтам.
 *
 * `req.text()` сначала съедает весь поток: на замере 6 МБ без Content-Length
 * обработчик отвечал 413 через ~10.5 с, прочитав все 6144 КБ. Для роута, за
 * который можно платить только размер заявки, это значит «потолок не границы,
 * а вежливость»: память процесса считается атакующим. Здесь поток останавливается
 * на переходе лимита, недочитанный хвост отсекается `cancel()`.
 *
 * Возвращает null, если тело больше потолка. Склеивание через Buffer, а не через
 * конкатенацию строк: UTF-8-последовательность может переехать границу чанка, и
 * посимвольная декодировация каждого куска дала бы битые знаки.
 */
export async function readCappedBody(
  req: Request,
  maxBytes: number = WEBHOOK_MAX_BODY_BYTES,
): Promise<Buffer | null> {
  if (!req.body) return Buffer.alloc(0)
  const reader = req.body.getReader()
  const chunks: Buffer[] = []
  let received = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    received += value.byteLength
    if (received > maxBytes) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(Buffer.from(value))
  }
  // Keep request bytes intact until the raw HMAC has been verified.
  return Buffer.concat(chunks, received)
}

/**
 * Constant-time сверка подписи.
 *
 * Порядок именно такой: сначала наличие и форма заголовка (у `timingSafeEqual`
 * разная длина буферов — исключение, а не `false`), и лишь потом побайтовое
 * сравнение. Секрет в ответ не попадает ни при каком исходе.
 */
export function verifySignature(
  rawBody: string | Uint8Array,
  header: string | null,
  secret: string,
): VerifyResult {
  if (!header) return { ok: false, reason: "Заголовок x-verso-sign отсутствует" }
  if (!header.startsWith(SIGNATURE_PREFIX)) {
    return { ok: false, reason: "Неизвестный алгоритм подписи" }
  }
  const provided = header.slice(SIGNATURE_PREFIX.length).trim().toLowerCase()
  if (!HEX_RE.test(provided)) return { ok: false, reason: "Подпись — не hex sha256" }
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex")
  const a = Buffer.from(provided, "utf8")
  const b = Buffer.from(expected, "utf8")
  if (a.length !== b.length) return { ok: false, reason: "Длина подписи не совпадает" }
  if (!timingSafeEqual(a, b)) return { ok: false, reason: "Подпись не совпадает" }
  return { ok: true }
}

/** Готовые значения для `prisma.lead.create` (status — дефолт NEW). */
export interface LeadDraft {
  sourceEventId: string
  name: string | null
  email: string | null
  phone: string | null
  telegram: string | null
  message: string | null
  meta: string
}

export type IntakeResult =
  | { kind: "lead"; lead: LeadDraft }
  | { kind: "ignored"; reason: string }
  | { kind: "bad-request"; reason: string }
  | { kind: "stale"; reason: string }

/** Ключи формы нормализуются: «E-mail», «Phone Number», «телефон» — одно и то же. */
function normKey(key: string): string {
  return key.trim().toLowerCase().replace(/[\s._-]+/g, "")
}

const NAME_KEYS = new Set(["name", "имя", "contactname", "fio", "фио", "yourname"])
const EMAIL_KEYS = new Set(["email", "emailaddress", "mail", "почта"])
const PHONE_KEYS = new Set(["phone", "phonenumber", "tel", "телефон", "mobile", "номер"])
const TELEGRAM_KEYS = new Set(["telegram", "telegramusername", "tg", "телеграм"])
const MESSAGE_KEYS = new Set([
  "message",
  "сообщение",
  "comment",
  "комментарий",
  "text",
  "question",
  "вопрос",
  "desiredresult",
])

/** Скаляр формы → строка; объекты и массивы не принимаются. */
function scalar(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === "string") return value.trim()
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : null
  if (typeof value === "boolean") return value ? "да" : "нет"
  return null
}

function pick(fields: Record<string, unknown>, keys: Set<string>): string | null {
  for (const [rawKey, rawValue] of Object.entries(fields)) {
    if (!keys.has(normKey(rawKey))) continue
    const value = scalar(rawValue)
    if (value) return value
  }
  return null
}

function slice(value: string | null, max: number): string | null {
  if (!value) return null
  return value.length > max ? value.slice(0, max) : value
}

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * Приводит `data` вебхука к наброску лида.
 *
 * `submissionId` обязателен: без него нет внешнего ключа, а значит и защиты от
 * дублей — восемь ретраев verso оставили бы восемь одинаковых заявок (§5 в).
 */
export function parseSubmissionEvent(
  body: unknown,
  headerEvent: string | null,
  now: number = Date.now(),
): IntakeResult {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { kind: "bad-request", reason: "Тело — не JSON-объект" }
  }
  const envelope = body as { event?: unknown; data?: unknown; sentAt?: unknown }
  if (typeof envelope.event !== "string" || envelope.event.length === 0) {
    return { kind: "bad-request", reason: "Нет поля event" }
  }
  if (headerEvent !== null && headerEvent !== envelope.event) {
    return { kind: "bad-request", reason: "x-verso-event не совпадает с телом" }
  }
  if (envelope.event !== "form.submitted") {
    return { kind: "ignored", reason: `Событие ${envelope.event} не принимается` }
  }

  const data = envelope.data
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { kind: "bad-request", reason: "Нет поля data" }
  }
  const payload = data as Record<string, unknown>

  const submissionId =
    typeof payload.submissionId === "string" ? payload.submissionId.trim() : ""
  if (!submissionId || submissionId.length > 64) {
    return { kind: "bad-request", reason: "Нет submissionId" }
  }
  if (typeof payload.ts !== "number" || !Number.isFinite(payload.ts)) {
    return { kind: "bad-request", reason: "Нет числового ts" }
  }
  // Verso outbox может повторять доставку часами. data.ts — неизменная
  // дата заявки; sentAt, если передан, — метка конкретной попытки внутри
  // подписанного тела. Старые отправители по-прежнему проверяются по data.ts.
  if (envelope.sentAt !== undefined && (
    typeof envelope.sentAt !== "number" || !Number.isFinite(envelope.sentAt)
  )) {
    return { kind: "bad-request", reason: "Нет числового sentAt" }
  }
  const deliveryTs = typeof envelope.sentAt === "number" ? envelope.sentAt : payload.ts
  // Не ослабляем двустороннее окно: перехваченное тело с просроченным sentAt
  // или заявка из будущего остаются недопустимыми.
  if (Math.abs(now - deliveryTs) > WEBHOOK_MAX_SKEW_MS || payload.ts > now + WEBHOOK_MAX_SKEW_MS) {
    return { kind: "stale", reason: "Метка времени вне допустимого окна" }
  }

  const rawFields = payload.fields
  if (!rawFields || typeof rawFields !== "object" || Array.isArray(rawFields)) {
    return { kind: "bad-request", reason: "Поля заявки должны быть объектом" }
  }
  const fields = rawFields as Record<string, unknown>
  const keys = Object.keys(fields)
  if (keys.length > WEBHOOK_MAX_FIELDS) {
    return { kind: "bad-request", reason: `Слишком много полей (макс. ${WEBHOOK_MAX_FIELDS})` }
  }

  const clean: Record<string, string | number | boolean | null> = {}
  let fieldsTruncated = false
  for (const key of keys) {
    const trimmed = key.trim()
    if (!trimmed || trimmed.length > 64) {
      return { kind: "bad-request", reason: "Недопустимое имя поля" }
    }
    const value = fields[key]
    if (value !== null && value !== undefined && scalar(value) === null) {
      return { kind: "bad-request", reason: `Поле ${trimmed} — не скаляр` }
    }
    const text = scalar(value)
    if (text !== null && text.length > LIMITS.customFieldValue) fieldsTruncated = true
    clean[trimmed] = text === null ? null : text.slice(0, LIMITS.customFieldValue)
  }

  const formSlug = typeof payload.formSlug === "string" ? payload.formSlug.trim() : ""
  const formName =
    typeof payload.formName === "string" && payload.formName.trim()
      ? payload.formName.trim()
      : "Заявка"
  const formId = typeof payload.formId === "string" ? payload.formId.trim() : ""

  const rawEmail = pick(fields, EMAIL_KEYS)
  // В колонку попадает только похожее на email: «иван» из поля «email» должен
  // остаться в meta, а не притворяться адресом.
  const email =
    rawEmail && rawEmail.length <= LIMITS.email && EMAIL_SHAPE.test(rawEmail) ? rawEmail : null

  const bounded = (value: string | null, max: number) => {
    if (value !== null && value.length > max) fieldsTruncated = true
    return slice(value, max)
  }
  const name = bounded(pick(fields, NAME_KEYS), LIMITS.shortName)
  const phone = bounded(pick(fields, PHONE_KEYS), LIMITS.phone)
  const telegram = bounded(pick(fields, TELEGRAM_KEYS), LIMITS.shortName)
  const message = bounded(pick(fields, MESSAGE_KEYS), LIMITS.text)
  if (formName.length > 120) fieldsTruncated = true

  return {
    kind: "lead",
    lead: {
      sourceEventId: submissionId,
      name,
      email,
      phone,
      telegram,
      message,
      // Схема формы живёт в verso; здесь — всё как принято, плюс контекст формы.
      meta: JSON.stringify({
        formId: formId || null,
        formSlug: formSlug || null,
        formName: formName.slice(0, 120),
        fields: clean,
        ...(fieldsTruncated ? { fieldsTruncated: true } : {}),
      }),
    },
  }
}

/**
 * Текст уведомления. Без parse_mode (§4.2): данные заявки не могут стать
 * разметкой сообщения, управляющие символы вырезаются. Отправляет
 * sendTelegram (src/lib/telegram.ts:49), потолок длины — его же 4000 символов.
 */
export function leadMessage(lead: LeadDraft): string {
  const meta = safeMeta(lead.meta)
  const lines = [`Новая заявка: ${meta.formName ?? "Заявка"}`]
  const details = [
    lead.name && `Имя: ${lead.name}`,
    lead.email && `Email: ${lead.email}`,
    lead.phone && `Телефон: ${lead.phone}`,
    lead.telegram && `Telegram: ${lead.telegram}`,
    lead.message && `Сообщение: ${lead.message}`,
    meta.formSlug && `Форма: ${meta.formSlug}`,
  ].filter(Boolean) as string[]
  lines.push("", ...details)
  const text = lines.join("\n").replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, "")
  return text.length > 4000 ? `${text.slice(0, 3999)}…` : text
}

function safeMeta(raw: string): { formName?: string; formSlug?: string | null } {
  try {
    const parsed = JSON.parse(raw) as { formName?: string; formSlug?: string | null }
    return parsed && typeof parsed === "object" ? parsed : {}
  } catch {
    return {}
  }
}
