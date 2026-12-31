import { describe, expect, it } from "vitest"
import {
  WEBHOOK_MAX_FIELDS,
  WEBHOOK_MAX_SKEW_MS,
  leadMessage,
  parseSubmissionEvent,
} from "@/lib/verso-webhook"
import { LIMITS } from "@/server/validation"

/**
 * Гейт Г2 (§4.2/§6.3) — разбор конверта: кривая форма, чужой event, stale ts,
 * ts из будущего, не-скаляры, лимиты полей, соответствие колонок Lead.
 */

const NOW = 1_764_500_000_000

function envelope(data: Record<string, unknown>, event = "form.submitted") {
  return { event, data }
}

const GOOD = {
  ts: NOW,
  submissionId: "sub-42",
  formId: "frm-1",
  formSlug: "zayavka",
  formName: "Заявка на ремонт",
  fields: {
    name: "  Аня Петрова ",
    "E-mail": "anya@example.com",
    phone: "+7 900 000-00-00",
    telegram: "@anya",
    message: "Кухня, 12 м²",
    utm_source: "yandex",
    page_url: "https://example.ru/remont",
  },
}

describe("parseSubmissionEvent", () => {
  it("принимает старую заявку только с актуальной подписанной меткой доставки", () => {
    const data = { ...GOOD, ts: NOW - 3_600_000 }
    const retried = { event: "form.submitted", data, sentAt: NOW }
    expect(parseSubmissionEvent(retried, "form.submitted", NOW).kind).toBe("lead")
    expect(parseSubmissionEvent({ ...retried, sentAt: NOW - 400_000 }, null, NOW).kind).toBe("stale")
    expect(parseSubmissionEvent({ ...retried, sentAt: NOW + 400_000 }, null, NOW).kind).toBe("stale")
    expect(parseSubmissionEvent({ ...retried, sentAt: null }, null, NOW).kind).toBe("bad-request")
    expect(parseSubmissionEvent({ ...retried, data: { ...data, ts: NOW + 400_000 } }, null, NOW).kind).toBe("stale")
  })

  it("собирает лид из валидного события", () => {
    const result = parseSubmissionEvent(envelope(GOOD), "form.submitted", NOW)
    expect(result.kind).toBe("lead")
    if (result.kind !== "lead") return
    expect(result.lead).toMatchObject({
      sourceEventId: "sub-42",
      name: "Аня Петрова",
      email: "anya@example.com",
      phone: "+7 900 000-00-00",
      telegram: "@anya",
      message: "Кухня, 12 м²",
    })
    const meta = JSON.parse(result.lead.meta)
    expect(meta.formSlug).toBe("zayavka")
    expect(meta.formName).toBe("Заявка на ремонт")
    expect(meta.fields.utm_source).toBe("yandex")
    expect(meta.fields.page_url).toBe("https://example.ru/remont")
  })

  it("нормализует ключи: «телефон», «Почта», «ФИО» узнаются", () => {
    const result = parseSubmissionEvent(
      envelope({
        ts: NOW,
        submissionId: "sub-1",
        fields: { "Телефон ": "7999", Почта: "a@b.dev", ФИО: "Иван" },
      }),
      null,
      NOW,
    )
    expect(result.kind).toBe("lead")
    if (result.kind !== "lead") return
    expect(result.lead).toMatchObject({ phone: "7999", email: "a@b.dev", name: "Иван" })
  })

  it("не пишет в email то, что адресом не является", () => {
    const result = parseSubmissionEvent(
      envelope({ ts: NOW, submissionId: "sub-2", fields: { email: "иван" } }),
      null,
      NOW,
    )
    expect(result.kind).toBe("lead")
    if (result.kind !== "lead") return
    expect(result.lead.email).toBeNull()
    expect(JSON.parse(result.lead.meta).fields.email).toBe("иван")
  })

  it("число и флажок из формы доезжают строками", () => {
    const result = parseSubmissionEvent(
      envelope({
        ts: NOW,
        submissionId: "sub-3",
        fields: { budget: 120000, agree: true, empty: null },
      }),
      null,
      NOW,
    )
    if (result.kind !== "lead") throw new Error("ожидался лид")
    expect(JSON.parse(result.lead.meta).fields).toEqual({
      budget: "120000",
      agree: "да",
      empty: null,
    })
  })

  it("чужое событие — ignored, а не ошибка (§4.2: 200 ignored)", () => {
    const result = parseSubmissionEvent({ event: "entry.published", data: { id: "e1" } }, "entry.published", NOW)
    expect(result).toEqual({
      kind: "ignored",
      reason: "Событие entry.published не принимается",
    })
  })

  it("заголовок события, не совпадающий с телом, — 400", () => {
    expect(parseSubmissionEvent(envelope(GOOD), "entry.updated", NOW).kind).toBe("bad-request")
  })

  it("кривая форма тела — 400", () => {
    expect(parseSubmissionEvent(null, null, NOW)).toEqual({
      kind: "bad-request",
      reason: "Тело — не JSON-объект",
    })
    expect(parseSubmissionEvent([], null, NOW).kind).toBe("bad-request")
    expect(parseSubmissionEvent({ event: "", data: GOOD }, null, NOW).reason).toBe("Нет поля event")
    expect(parseSubmissionEvent({ event: "form.submitted" }, null, NOW).reason).toBe("Нет поля data")
  })

  it("без submissionId заявку не принимаем: защита от дублей невозможна", () => {
    const noId = { ...GOOD, submissionId: "  " }
    expect(parseSubmissionEvent(envelope(noId), null, NOW).reason).toBe("Нет submissionId")
  })

  it("просроченная метка — stale (§4.2: |now − ts| > 300000 → 401)", () => {
    const old = { ...GOOD, ts: NOW - WEBHOOK_MAX_SKEW_MS - 1 }
    expect(parseSubmissionEvent(envelope(old), null, NOW).kind).toBe("stale")
  })

  it("метка из будущего — тоже stale, а не «вечный пропуск»", () => {
    const future = { ...GOOD, ts: NOW + WEBHOOK_MAX_SKEW_MS + 1 }
    expect(parseSubmissionEvent(envelope(future), null, NOW).kind).toBe("stale")
  })

  it("граница окна жива, не-числовой ts — 400", () => {
    const edge = { ...GOOD, ts: NOW - WEBHOOK_MAX_SKEW_MS }
    expect(parseSubmissionEvent(envelope(edge), null, NOW).kind).toBe("lead")
    expect(parseSubmissionEvent(envelope({ ...GOOD, ts: "1764500000000" }), null, NOW).reason).toBe(
      "Нет числового ts",
    )
  })

  it("вложенный объект в полях — 400, а не [object Object] в базе", () => {
    const deep = { ...GOOD, fields: { name: "Аня", nested: { a: { b: 1 } } } }
    expect(parseSubmissionEvent(envelope(deep), null, NOW).reason).toBe("Поле nested — не скаляр")
  })

  it("больше 80 полей — 400", () => {
    const fields = Object.fromEntries(
      Array.from({ length: WEBHOOK_MAX_FIELDS + 1 }, (_, i) => [`k${i}`, "v"]),
    )
    expect(parseSubmissionEvent(envelope({ ...GOOD, fields }), null, NOW).reason).toBe(
      `Слишком много полей (макс. ${WEBHOOK_MAX_FIELDS})`,
    )
  })

  it("обрезает значения по лимитам CRM, не теряя остальное", () => {
    const result = parseSubmissionEvent(
      envelope({
        ts: NOW,
        submissionId: "sub-4",
        fields: { name: "a".repeat(1500), message: "м".repeat(5000) },
      }),
      null,
      NOW,
    )
    if (result.kind !== "lead") throw new Error("ожидался лид")
    expect(result.lead.name).toHaveLength(120)
    expect(result.lead.message).toHaveLength(2000)
    // В meta уезжает всё поле, но не длиннее лимита значения кастомного поля CRM.
    expect(JSON.parse(result.lead.meta).fields.name).toHaveLength(LIMITS.customFieldValue)
    expect(JSON.parse(result.lead.meta).fieldsTruncated).toBe(true)
  })

  it("marks even a short-field-only truncation and leaves normal forms unmarked", () => {
    const longName = parseSubmissionEvent(
      envelope({ ts: NOW, submissionId: "local-long-name", fields: { name: "a".repeat(121) } }),
      null, NOW,
    )
    if (longName.kind !== "lead") throw new Error("expected lead")
    expect(longName.lead.name).toHaveLength(120)
    expect(JSON.parse(longName.lead.meta).fieldsTruncated).toBe(true)

    const ordinary = parseSubmissionEvent(
      envelope({ ts: NOW, submissionId: "local-normal", fields: { name: "Normal", message: "Short" } }),
      null, NOW,
    )
    if (ordinary.kind !== "lead") throw new Error("expected lead")
    expect(JSON.parse(ordinary.lead.meta).fieldsTruncated).toBeUndefined()
  })

  it("пустая форма принимает заявку без полей", () => {
    const result = parseSubmissionEvent(
      envelope({ ts: NOW, submissionId: "sub-5", fields: {} }),
      null,
      NOW,
    )
    expect(result.kind).toBe("lead")
    if (result.kind !== "lead") return
    expect(result.lead).toMatchObject({ sourceEventId: "sub-5", name: null, message: null })
  })
})

describe("leadMessage", () => {
  function draft(overrides: Record<string, unknown> = {}) {
    return {
      sourceEventId: "sub-1",
      name: "Аня",
      email: null,
      phone: null,
      telegram: null,
      message: null,
      meta: JSON.stringify({ formSlug: "zayavka", formName: "Ремонт" }),
      ...overrides,
    }
  }

  it("собирает читаемое письмо с именем формы", () => {
    const text = leadMessage(draft({ email: "a@b.dev", message: "Кухня" }))
    expect(text).toContain("Новая заявка: Ремонт")
    expect(text).toContain("Имя: Аня")
    expect(text).toContain("Email: a@b.dev")
    expect(text).toContain("Сообщение: Кухня")
    expect(text).toContain("Форма: zayavka")
  })

  it("вырезает управляющие символы", () => {
    const text = leadMessage(draft({ name: "А\u001B[31Bня\u0000" }))
    expect(text).not.toContain("\u001B")
    expect(text).not.toContain("\u0000")
  })

  it("режет длинное сообщение до лимита Telegram", () => {
    const text = leadMessage(draft({ message: "x".repeat(20000) }))
    expect(text.length).toBeLessThanOrEqual(4000)
  })

  it("битый meta JSON не роняет уведомление", () => {
    const text = leadMessage(draft({ meta: "{не json" }))
    expect(text).toContain("Новая заявка:")
  })
})
