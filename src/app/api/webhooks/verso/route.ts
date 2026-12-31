import { prisma } from "@/lib/prisma"
import { WEBHOOK_WINDOW, WEBHOOK_GLOBAL_WINDOW, RATE_LIMIT_MESSAGE, clientKey, consume } from "@/lib/rate-limit"
import { isUniqueViolation } from "@/server/invoice-number"
import {
  declaredTooLarge,
  leadMessage,
  parseSubmissionEvent,
  readCappedBody,
  verifySignature,
  type LeadDraft,
} from "@/lib/verso-webhook"
import { sendTelegram } from "@/lib/telegram"

/**
 * Точка приёма вебхуков verso (третий REST-роут после `api/auth` и `api/trpc`).
 *
 * Единственный вход для чужого процесса, поэтому порядок проверки жёсткий:
 * лимит по адресу → секрет → размер тела → подпись над СЫРЫМ байтами → форма
 * события → дедуп → запись. Ни один отказ не раскрывает секрет и не оставляет
 * частичных данных: `Lead` создаётся одной строкой, уведомление — после
 * коммита записи и вне её судьбы (§4.2: «упал — запись в Activity, ingestion
 * НЕ фейлить»).
 *
 * `proxy` к `/api` не применяется (`src/proxy.ts:56-57`), так что подпись —
 * вся аутентификация этого маршрута.
 */

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  })
}

/**
 * Состояние доставки уведомления. Пишется в Activity (type NOTE, без dealId —
 * лида в таймлайне сделки ещё нет), потому что §4.2 требует именно эту запись,
 * а `activitiesRouter.getAll` показывает строки и без привязки.
 */
async function recordNotifyFailure(sourceEventId: string, status: string, reason: string) {
  try {
    await prisma.activity.create({
      data: {
        type: "NOTE",
        title: "Заявка: Telegram не уведомлён",
        content: `status=${status} sourceEventId=${sourceEventId} причина=${reason}`.slice(0, 2000),
      },
    })
  } catch (error) {
    // Activity — диагностика, а не условие приёмки: её потеря не меняет ответ.
    console.error("[webhooks/verso] не удалось записать Activity:", error)
  }
}

async function handle(req: Request): Promise<Response> {
  // Потолок потока — первым, до чтения тела и до HMAC: смысл именно в том,
  // чтобы отказ не стоил ни байтов, ни криптографии. Два окна: по адресу
  // (честная справедливость для легитимного источника) и глобальное (его не
  // обойти перебором заголовка — src/lib/rate-limit.ts).
  const blocked = [
    consume("webhook-verso", clientKey(req.headers), WEBHOOK_WINDOW),
    consume("webhook-verso:global", "*", WEBHOOK_GLOBAL_WINDOW),
  ].find((gate) => !gate.allowed)
  if (blocked) {
    return new Response(JSON.stringify({ error: RATE_LIMIT_MESSAGE }), {
      status: 429,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "retry-after": String(Math.ceil(blocked.retryAfterMs / 1000)),
      },
    })
  }

  const secret = (process.env.VERSO_WEBHOOK_SECRET ?? "").trim()
  if (!secret) {
    // Явный отказ вместо «молчаливого приёма»: без секрета роут не может
    // отличить заявку от подделки, и 200 здесь означал бы дыру.
    console.error("[webhooks/verso] VERSO_WEBHOOK_SECRET не задан — приём заявок отключён")
    return json(500, { error: "Webhook secret is not configured" })
  }

  // Отказ до чтения тела: заголовок можно подделать, поэтому это экономия, а
  // настоящая граница — потолок в `readCappedBody`, который останавливает само
  // чтение (замер: `req.text()` буферил 6 МБ целиком и отвечал 413 через 10.5 с).
  if (declaredTooLarge(req.headers.get("content-length"))) {
    return json(413, { error: "Payload too large" })
  }
  const raw = await readCappedBody(req)
  // Байты, а не заявленный размер: порог — WEBHOOK_MAX_BODY_BYTES
  // (src/lib/verso-webhook.ts:17).
  if (raw === null) {
    return json(413, { error: "Payload too large" })
  }

  const signed = verifySignature(raw, req.headers.get("x-verso-sign"), secret)
  if (!signed.ok) {
    console.warn(`[webhooks/verso] отказ по подписи: ${signed.reason}`)
    return json(401, { error: "Invalid signature" })
  }

  let body: unknown
  try {
    // Strict decoding prevents a malformed byte sequence from being silently
    // replaced after authentication. Retain BOM behavior of the prior parser.
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw))
  } catch {
    return json(400, { error: "Invalid JSON" })
  }

  const parsed = parseSubmissionEvent(body, req.headers.get("x-verso-event"))
  if (parsed.kind === "bad-request") return json(400, { error: parsed.reason })
  // Окно ±300 с живёт в WEBHOOK_MAX_SKEW_MS (src/lib/verso-webhook.ts:20),
  // двойное: метка из будущего не должна давать «вечный» пропуск повтора.
  if (parsed.kind === "stale") return json(401, { error: parsed.reason })
  // Чужое событие — 200: для verso это «доставлено», иначе 8 ретраев впустую.
  if (parsed.kind === "ignored") return json(200, { ok: true, status: "ignored" })

  const draft: LeadDraft = parsed.lead
  const existing = await prisma.lead.findUnique({
    where: { sourceEventId: draft.sourceEventId },
    select: { id: true },
  })
  if (existing) return json(200, { ok: true, status: "duplicate" })

  let leadId: string
  try {
    const created = await prisma.lead.create({
      data: draft,
      select: { id: true },
    })
    leadId = created.id
  } catch (error) {
    // Гонка двух параллельных доставок одного submissionId: индекс уникальный,
    // проигравший получает P2002 и честный «duplicate», а не 500. Распознаёт
    // ошибку isUniqueViolation (src/server/invoice-number.ts:19).
    if (isUniqueViolation(error)) return json(200, { ok: true, status: "duplicate" })
    throw error
  }

  const note = await sendTelegram(leadMessage(draft))
  if (note.status !== "SENT") {
    await recordNotifyFailure(draft.sourceEventId, note.status, note.reason)
  }

  return json(200, { ok: true, status: "created", id: leadId })
}

export async function POST(req: Request): Promise<Response> {
  try {
    return await handle(req)
  } catch (error) {
    console.error("[webhooks/verso] обработка заявки не удалась:", error)
    return json(500, { error: "Webhook processing failed" })
  }
}
