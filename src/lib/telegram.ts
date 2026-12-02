/**
 * Уведомление о новой заявке в Telegram — голый fetch к Bot API (§4.2: новых
 * зависимостей нет, SDK не заводим).
 *
 * Best-effort по определению: функция не бросает наружу, приём заявки не
 * зависит от доставки уведомления. Сбои возвращаются кодом, и роут пишет о нём
 * строку в Activity (§4.2 буквально), а не откатывает запись.
 *
 * Хост зашит константой: `TELEGRAM_API_BASE` из env превратил бы переменную
 * окружения в переключатель SSRF-адреса.
 */
const TELEGRAM_API_HOST = "https://api.telegram.org"
const ERROR_LIMIT = 200
const DEFAULT_TIMEOUT_MS = 5000

export type NotifyStatus = "SENT" | "FAILED" | "SKIPPED"

export interface NotifyResult {
  status: NotifyStatus
  reason: string
}

/**
 * Токен вырезается из любой строки, идущей в лог или Activity: сообщение
 * движка может содержать URL запроса вместе с ним.
 */
export function redactToken(text: string, token: string): string {
  const clean = token ? text.split(token).join("[token]") : text
  const withoutControl = clean.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, "")
  return withoutControl.length > ERROR_LIMIT
    ? `${withoutControl.slice(0, ERROR_LIMIT - 1)}…`
    : withoutControl
}

export function telegramConfig(): { token: string; chatId: string; timeoutMs: number } | null {
  const token = (process.env.TELEGRAM_BOT_TOKEN ?? "").trim()
  const chatId = (process.env.TELEGRAM_CHAT_ID ?? "").trim()
  if (!token || !chatId) return null
  const parsed = Number(process.env.TELEGRAM_TIMEOUT_MS)
  const timeoutMs =
    Number.isFinite(parsed) && parsed >= 500 && parsed <= 30_000 ? parsed : DEFAULT_TIMEOUT_MS
  return { token, chatId, timeoutMs }
}

/**
 * sendMessage без parse_mode: данные заявки не становятся разметкой.
 * `text` строится вызывающим кодом (`leadMessage`) и уже ограничен по длине.
 */
export async function sendTelegram(text: string): Promise<NotifyResult> {
  const config = telegramConfig()
  if (!config) {
    return { status: "SKIPPED", reason: "TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID не заданы" }
  }
  try {
    const res = await fetch(`${TELEGRAM_API_HOST}/bot${config.token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: config.chatId,
        text,
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(config.timeoutMs),
      cache: "no-store",
    })
    // Тело ответа Bot API может содержать текст чата — фиксируем только код.
    if (!res.ok) return { status: "FAILED", reason: `Telegram HTTP ${res.status}` }
    return { status: "SENT", reason: "" }
  } catch (error) {
    const message = error instanceof Error ? error.name : String(error)
    return { status: "FAILED", reason: redactToken(`Telegram: ${message}`, config.token) }
  }
}
