import { describe, expect, it } from "vitest"
import { createHmac } from "node:crypto"
import {
  SIGNATURE_PREFIX,
  WEBHOOK_MAX_BODY_BYTES,
  declaredTooLarge,
  verifySignature,
} from "@/lib/verso-webhook"

/**
 * Гейт Г2 (§4.2) — верификатор подписи отдельно от роута: «валидная/битая/
 * чужая подпись, разная длина, отсутствующий заголовок». Единственный источник
 * истины для расчёта — тот же HMAC, что делает доставка verso (`x-verso-sign` в
 * её `deliverWebhook`), а не строка из этого теста.
 */

const SECRET = "unit-test-secret-не-боевой"
const BODY = JSON.stringify({
  event: "form.submitted",
  data: { ts: Date.now(), submissionId: "sub-1", fields: { name: "Аня" } },
})

function sign(body: string, secret: string = SECRET) {
  return `${SIGNATURE_PREFIX}${createHmac("sha256", secret).update(body, "utf8").digest("hex")}`
}

describe("verifySignature", () => {
  it("принимает корректную подпись verso", () => {
    expect(verifySignature(BODY, sign(BODY), SECRET)).toEqual({ ok: true })
  })

  it("отклоняет тело, изменённое после подписи", () => {
    const header = sign(BODY)
    const tampered = BODY.replace("Аня", "Вася")
    expect(verifySignature(tampered, header, SECRET).ok).toBe(false)
  })

  it("отклоняет подпись, рассчитанную чужим секретом", () => {
    expect(verifySignature(BODY, sign(BODY, "другой-секрет"), SECRET).ok).toBe(false)
  })

  it("отклоняет отсутствующий заголовок", () => {
    const result = verifySignature(BODY, null, SECRET)
    expect(result).toEqual({ ok: false, reason: "Заголовок x-verso-sign отсутствует" })
  })

  it("отклоняет пустой заголовок (не падает на timingSafeEqual)", () => {
    expect(verifySignature(BODY, "", SECRET).ok).toBe(false)
  })

  it("отклоняет неизвестный алгоритм в префиксе", () => {
    expect(verifySignature(BODY, `md5=${"0".repeat(32)}`, SECRET).ok).toBe(false)
  })

  it("отклоняет подпись короче ожидаемой (разная длина буферов)", () => {
    // Раньше этот случай ронял timingSafeEqual исключением, а не отказом.
    const short = `${SIGNATURE_PREFIX}${"a".repeat(16)}`
    expect(verifySignature(BODY, short, SECRET).ok).toBe(false)
  })

  it("отклоняет не-hex содержимое той же длины", () => {
    const notHex = `${SIGNATURE_PREFIX}${"z".repeat(64)}`
    expect(verifySignature(BODY, notHex, SECRET).ok).toBe(false)
  })

  it("принимает hex в верхнем регистре как то же значение", () => {
    const upper = SIGNATURE_PREFIX + sign(BODY).slice(SIGNATURE_PREFIX.length).toUpperCase()
    expect(verifySignature(BODY, upper, SECRET).ok).toBe(true)
    // Регистр hex — представление, а не содержание: принять оба значит не
    // добавить и не отнять ни байта у стойкости (подпись по-прежнему знает
    // только тот, у кого есть секрет).
    expect(verifySignature(BODY, SIGNATURE_PREFIX + "z".repeat(64), SECRET).ok).toBe(false)
  })

  it("не выдаёт секрет в причине отказа", () => {
    const result = verifySignature(BODY, sign(BODY, "иной"), SECRET)
    expect(result.ok).toBe(false)
    expect(JSON.stringify(result)).not.toContain(SECRET)
  })

  it("подпись считается над сырыми байтами, а не над re-serialized JSON", () => {
    // Тело с незначащими пробелами: перечитать и сериализовать заново = другие
    // байты = другая подпись. Ровно поэтому роут считает HMAC по req.text().
    const raw =
      '{"event": "form.submitted", "data": {"fields": {"name": "Аня"}, "ts": 1, "submissionId": "sub-1"}}'
    const rehashed = JSON.stringify(JSON.parse(raw))
    expect(rehashed).not.toBe(raw)
    expect(verifySignature(raw, sign(raw), SECRET).ok).toBe(true)
    expect(verifySignature(rehashed, sign(raw), SECRET).ok).toBe(false)
  })
})

describe("declaredTooLarge", () => {
  it("ловит заявленный размер выше потолка", () => {
    expect(declaredTooLarge(String(WEBHOOK_MAX_BODY_BYTES + 1))).toBe(true)
  })

  it("пропускает ровно потолок, отсутствие и мусор", () => {
    expect(declaredTooLarge(String(WEBHOOK_MAX_BODY_BYTES))).toBe(false)
    expect(declaredTooLarge(null)).toBe(false)
    expect(declaredTooLarge("")).toBe(false)
    expect(declaredTooLarge("abc")).toBe(false)
  })
})
