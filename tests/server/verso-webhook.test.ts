import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createHmac } from "node:crypto"
import { prisma } from "@/lib/prisma"
import { SIGNATURE_PREFIX, WEBHOOK_MAX_BODY_BYTES } from "@/lib/verso-webhook"
import { RATE_LIMIT_MESSAGE, WEBHOOK_WINDOW, WEBHOOK_GLOBAL_WINDOW, resetRateLimits } from "@/lib/rate-limit"

/**
 * Гейт Г2 (§4.2) — роут приёма на реальной тестовой SQLite (`file:./test.db`,
 * развёрнутый миграциями в `tests/global-setup.ts`). Сеть наружу не выходит:
 * `fetch` подменён счётчиком, поэтому «ровно один TG-вызов» — проверяемое
 * утверждение, а не обещание.
 */

const SECRET = "тестовый-общий-секрет-32+"
const TOKEN = "123456:SECRETTOKENнепопадаетвбазу"
const CHAT = "-100123"

let route: typeof import("@/app/api/webhooks/verso/route")
let calls: { url: string; init: RequestInit }[]

function payload(overrides: Record<string, unknown> = {}) {
  return {
    event: "form.submitted",
    data: {
      ts: Date.now(),
      submissionId: "sub-golden",
      formId: "frm-1",
      formSlug: "zayavka",
      formName: "Заявка на ремонт",
      fields: {
        name: "Аня",
        email: "anya@example.com",
        phone: "+79000000000",
        telegram: "@anya",
        message: "Кухня 12 м²",
        utm_source: "yandex",
      },
      ...overrides,
    },
  }
}

function signedRequest(
  body: string,
  opts: { secret?: string; sign?: boolean; event?: string | null; ip?: string } = {}
) {
  const secret = opts.secret ?? SECRET
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (opts.ip) headers["x-forwarded-for"] = opts.ip
  if (opts.sign !== false) {
    headers["x-verso-sign"] = `${SIGNATURE_PREFIX}${createHmac("sha256", secret).update(body, "utf8").digest("hex")}`
  }
  if (opts.event !== null) headers["x-verso-event"] = opts.event ?? "form.submitted"
  return new Request("http://localhost/api/webhooks/verso", { method: "POST", body, headers })
}

async function post(body: unknown, opts?: Parameters<typeof signedRequest>[1]) {
  const raw = typeof body === "string" ? body : JSON.stringify(body)
  return route.POST(signedRequest(raw, opts))
}

beforeAll(async () => {
  route = await import("@/app/api/webhooks/verso/route")
})

beforeEach(async () => {
  vi.stubEnv("TRUSTED_PROXY_IP_HEADER", "x-forwarded-for")
  // Окно лимитера живёт в модуле, а тестов в файле больше, чем лимит: без
  // сброса последний тест получал бы 429 вместо того статуса, который проверяет.
  resetRateLimits()
  process.env.VERSO_WEBHOOK_SECRET = SECRET
  process.env.TELEGRAM_BOT_TOKEN = TOKEN
  process.env.TELEGRAM_CHAT_ID = CHAT
  calls = []
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} })
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }),
  )
  await prisma.activity.deleteMany()
  await prisma.lead.deleteMany()
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  delete process.env.VERSO_WEBHOOK_SECRET
  delete process.env.TELEGRAM_BOT_TOKEN
  delete process.env.TELEGRAM_CHAT_ID
})

describe("POST /api/webhooks/verso — золотой путь", () => {
  it("заявка становится лидом, уведомление уходит ровно один раз", async () => {
    const res = await post(payload())
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, status: "created" })

    const leads = await prisma.lead.findMany()
    expect(leads).toHaveLength(1)
    expect(leads[0]).toMatchObject({
      sourceEventId: "sub-golden",
      name: "Аня",
      email: "anya@example.com",
      phone: "+79000000000",
      telegram: "@anya",
      message: "Кухня 12 м²",
      status: "NEW",
    })
    expect(JSON.parse(leads[0]!.meta!).fields.utm_source).toBe("yandex")
    expect(JSON.parse(leads[0]!.meta!).formSlug).toBe("zayavka")

    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`)
    const sent = JSON.parse(String((calls[0]!.init.body as string) ?? "{}")) as Record<string, unknown>
    expect(sent.chat_id).toBe(CHAT)
    expect(sent.parse_mode).toBeUndefined()
    expect(String(sent.text)).toContain("Аня")
    // Activity при успешной отправке не засоряет ленту.
    expect(await prisma.activity.count()).toBe(0)
  })

  it("без TELEGRAM_* заявка всё равно принята, сбой — в Activity (§4.2)", async () => {
    delete process.env.TELEGRAM_BOT_TOKEN
    const res = await post(payload({ submissionId: "sub-noken" }))
    expect(res.status).toBe(200)
    expect(await prisma.lead.count({ where: { sourceEventId: "sub-noken" } })).toBe(1)
    expect(calls).toHaveLength(0)

    const notes = await prisma.activity.findMany()
    expect(notes).toHaveLength(1)
    expect(notes[0]!.content).toContain("SKIPPED")
  })

  it("сбой Bot API не отменяет приёмку; токен не светится ни в БД, ни в ответе", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw Object.assign(new Error(`connect ${TOKEN}`), { name: "TypeError" })
      }),
    )
    const res = await post(payload({ submissionId: "sub-tgfail" }))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({ ok: true, status: "created" })
    expect(await prisma.lead.count({ where: { sourceEventId: "sub-tgfail" } })).toBe(1)

    const notes = await prisma.activity.findMany()
    expect(notes).toHaveLength(1)
    expect(notes[0]!.content).toContain("FAILED")
    const dump =
      JSON.stringify(notes) + JSON.stringify(await prisma.lead.findMany()) + JSON.stringify(body)
    expect(dump).not.toContain(TOKEN)
  })

  it("HTTP 4xx от Telegram — FAILED без тела ответа в базе", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("Too Many Requests", { status: 429 })))
    await post(payload({ submissionId: "sub-429" }))
    const note = await prisma.activity.findFirstOrThrow()
    expect(note.content).toContain("Telegram HTTP 429")
  })
})

describe("дедупликация (§7.6, §6.3 «дубль ×10»)", () => {
  it("повторная доставка того же submissionId → duplicate, один лид, один TG-вызов", async () => {
    const body = JSON.stringify(payload({ submissionId: "sub-dup" }))
    const first = await route.POST(signedRequest(body))
    expect(first.status).toBe(200)

    const second = await route.POST(signedRequest(body))
    expect(second.status).toBe(200)
    expect(await second.json()).toMatchObject({ ok: true, status: "duplicate" })

    expect(await prisma.lead.count({ where: { sourceEventId: "sub-dup" } })).toBe(1)
    expect(calls).toHaveLength(1)
  })

  it("десять повторов подряд оставляют ровно одну запись", async () => {
    const body = JSON.stringify(payload({ submissionId: "sub-x10" }))
    const statuses: string[] = []
    for (let i = 0; i < 10; i++) {
      const res = await route.POST(signedRequest(body))
      expect(res.status).toBe(200)
      statuses.push(String((await res.json() as { status?: string }).status))
    }
    expect(statuses.filter((s) => s === "created")).toHaveLength(1)
    expect(statuses.filter((s) => s === "duplicate")).toHaveLength(9)
    expect(await prisma.lead.count({ where: { sourceEventId: "sub-x10" } })).toBe(1)
    expect(calls).toHaveLength(1)
  })

  it("гонка двух параллельных доставок: P2002 превращается в duplicate, а не в 500", async () => {
    const body = JSON.stringify(payload({ submissionId: "sub-race" }))
    const results = await Promise.all([
      route.POST(signedRequest(body)),
      route.POST(signedRequest(body)),
    ])
    const codes = results.map((r) => r.status)
    expect(codes).toEqual([200, 200])
    const statuses = (await Promise.all(results.map((r) => r.json() as Promise<{ status?: string }>)))
      .map((b) => b.status)
      .sort()
    expect(statuses).toEqual(["created", "duplicate"])
    expect(await prisma.lead.count({ where: { sourceEventId: "sub-race" } })).toBe(1)
  })
})

describe("отказы (§7.7)", () => {
  it("битая подпись → 401 и ноль записей", async () => {
    const res = await post(payload({ submissionId: "sub-badsig" }), { secret: "чужой-секрет" })
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: "Invalid signature" })
    expect(await prisma.lead.count()).toBe(0)
    expect(calls).toHaveLength(0)
  })

  it("отсутствующий заголовок подписи → 401", async () => {
    const res = await post(payload({ submissionId: "sub-nosig" }), { sign: false })
    expect(res.status).toBe(401)
    expect(await prisma.lead.count()).toBe(0)
  })

  it("подпись не проходит, если тело подправили после подписи", async () => {
    const original = JSON.stringify(payload({ submissionId: "sub-tamper" }))
    const header = `${SIGNATURE_PREFIX}${createHmac("sha256", SECRET).update(original, "utf8").digest("hex")}`
    const tampered = original.replace("sub-tamper", "sub-tampered")
    const res = await route.POST(
      new Request("http://localhost/api/webhooks/verso", {
        method: "POST",
        body: tampered,
        headers: { "content-type": "application/json", "x-verso-sign": header, "x-verso-event": "form.submitted" },
      }),
    )
    expect(res.status).toBe(401)
    expect(await prisma.lead.count()).toBe(0)
  })

  it("stale ts → 401 (replay перехваченного тела с валидной подписью)", async () => {
    const res = await post(payload({ submissionId: "sub-replay", ts: Date.now() - 400_000 }))
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: "Метка времени вне допустимого окна" })
    expect(await prisma.lead.count()).toBe(0)
  })

  it("повторная доставка старой заявки с новой подписью остаётся идемпотентной", async () => {
    const event = payload({ submissionId: "sub-retried", ts: Date.now() - 3_600_000 })
    const body = { ...event, sentAt: Date.now() }
    const res = await post(body)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ status: "created" })
    const retry = await post({ ...body, sentAt: Date.now() })
    expect(retry.status).toBe(200)
    expect(await retry.json()).toMatchObject({ status: "duplicate" })
    expect(await prisma.lead.count()).toBe(1)
    expect(calls).toHaveLength(1)
  })

  it("ts из будущего → 401", async () => {
    const res = await post(payload({ submissionId: "sub-future", ts: Date.now() + 400_000 }))
    expect(res.status).toBe(401)
    expect(await prisma.lead.count()).toBe(0)
  })

  it("кривой JSON при валидной подписи → 400", async () => {
    const res = await post("{not json", { sign: false })
    expect(res.status).toBe(401)
    const raw = "{\"event\":\"form.submitted\",\"data\":"
    const res2 = await route.POST(signedRequest(raw))
    expect(res2.status).toBe(400)
    expect(await res2.json()).toEqual({ error: "Invalid JSON" })

    // The signature describes request bytes, not a replacement-character decode.
    // A signed but non-UTF-8 body must fail JSON validation, never ingestion.
    const invalidEncoding = Uint8Array.from([0xc3])
    const sign = createHmac("sha256", SECRET).update(invalidEncoding).digest("hex")
    const malformed = new Request("http://localhost/api/webhooks/verso", {
      method: "POST",
      body: invalidEncoding,
      headers: { "content-type": "application/json", "x-verso-sign": `${SIGNATURE_PREFIX}${sign}` },
    })
    const res3 = await route.POST(malformed)
    expect(res3.status).toBe(400)
    expect(await res3.json()).toEqual({ error: "Invalid JSON" })
    expect(await prisma.lead.count()).toBe(0)
    expect(calls).toHaveLength(0)
  })

  it("чужой event → 200 ignored, verso перестаёт ретраить", async () => {
    const res = await post({ event: "entry.published", data: { id: "e1" } }, { event: "entry.published" })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, status: "ignored" })
    expect(await prisma.lead.count()).toBe(0)
  })

  it("тело 1 МБ → 413, тело не разбирается и не пишется", async () => {
    const big = JSON.stringify(payload({ submissionId: "sub-big", fields: { blob: "x".repeat(1024 * 1024) } }))
    expect(Buffer.byteLength(big, "utf8")).toBeGreaterThan(WEBHOOK_MAX_BODY_BYTES)
    const res = await route.POST(signedRequest(big))
    expect(res.status).toBe(413)
    expect(await prisma.lead.count()).toBe(0)
  })

  it("тело без Content-Length режется на потоке, а не буферится целиком", async () => {
    // Тот же 413, что и выше, но заголовок заявить нельзя: тело прилетает
    // кусками. Живой замер production-сервера (6 МБ по 64 КБ каждые 100 мс):
    // ответ приходил через ~10.5 с, когда было отправлено все 6144 КБ — то есть
    // `req.text()` сначала съедал весь поток, и только потом срабатывал
    // `Buffer.byteLength`. Потолок обязан останавливать ЧТЕНИЕ, иначе одна
    // нога считает память процесса, а не размер заявки.
    const chunk = new Uint8Array(64 * 1024)
    const limit = 6 * 1024 * 1024
    let pulled = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= limit) {
          controller.close()
          return
        }
        pulled += chunk.byteLength
        controller.enqueue(chunk)
      },
    })
    const res = await route.POST(
      new Request("http://localhost/api/webhooks/verso", {
        method: "POST",
        // @ts-expect-error — `duplex` есть в типе undici, но не в lib DOM RequestInit.
        duplex: "half",
        body: stream,
        headers: { "content-type": "application/json" },
      }) as Request,
    )
    expect(res.status).toBe(413)
    // Потолок + один шаг чтения: больше обработчик не тянет.
    expect(pulled, `прочитано ${pulled} байт`).toBeLessThanOrEqual(WEBHOOK_MAX_BODY_BYTES + 64 * 1024)
    expect(await prisma.lead.count()).toBe(0)
  })

  it("глубоко вложенное поле → 400 вместо стека в БД", async () => {
    let deep: Record<string, unknown> = { end: 1 }
    for (let i = 0; i < 200; i++) deep = { nested: deep }
    const res = await post(payload({ submissionId: "sub-deep", fields: { tree: deep } }))
    expect(res.status).toBe(400)
    expect(await prisma.lead.count()).toBe(0)
  })

  it("без VERSO_WEBHOOK_SECRET роут отказывается принимать что бы то ни было", async () => {
    delete process.env.VERSO_WEBHOOK_SECRET
    const res = await post(payload({ submissionId: "sub-nosecret" }))
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: "Webhook secret is not configured" })
    expect(await prisma.lead.count()).toBe(0)
  })
})

describe("данные пользователя остаются данными (§6.3)", () => {
  it("SQL-инъекция в полях не трогает схему: Prisma параметризует запрос", async () => {
    const evil = 'Аня"); DROP TABLE "Lead"; --'
    const res = await post(
      payload({ submissionId: "sub-sqli", fields: { name: evil, message: evil, email: "a@b.dev" } }),
    )
    expect(res.status).toBe(200)
    // Таблица жива, строка хранится как текст, а не как SQL.
    expect(await prisma.lead.count({ where: { sourceEventId: "sub-sqli" } })).toBe(1)
    const lead = await prisma.lead.findFirstOrThrow({ where: { sourceEventId: "sub-sqli" } })
    expect(lead.name).toBe(evil.slice(0, 120))
    // Defined истинна всегда: $queryRaw возвращает массив. Проверяем то, ради
    // чего кейс написан, — схему не тронуло, таблицы на месте.
    const rows = (await prisma.$queryRaw`SELECT name FROM sqlite_master WHERE type='table'`) as unknown as Array<{ name: string }>
    const present = rows.map((row) => row.name)
    for (const needed of ["Lead", "Deal", "Invoice", "User", "Session", "PipelineStage"]) {
      expect(present, `после инъекции пропала таблица ${needed}`).toContain(needed)
    }
  })

  it("XSS-нагрузка хранится как есть: экранирование — задача рендера, не записи", async () => {
    const xss = '<img src=x onerror="alert(1)">'
    const res = await post(payload({ submissionId: "sub-xss", fields: { message: xss, name: "Аня" } }))
    const lead = await prisma.lead.findFirstOrThrow({ where: { sourceEventId: "sub-xss" } })
    expect(lead.message).toBe(xss)
    // Роут отвечает только JSON — HTML из его тела не строится никогда.
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8")
    expect((await res.json() as { error?: string }).error).toBeUndefined()
  })
})

/**
 * Гейт #186 (волна 5, план §4): потолок потока на реальном обработчике.
 *
 * Проверка сделана на запросах БЕЗ подписи нарочно: пока лимит не сработал,
 * ответ — 401 от HMAC. Если бы отказ стоял после подписи, 31-й запрос тоже
 * получил бы 401, и тест бы молчал. 429 на 31-м значит, что отказ случается
 * дешевле подписи и не тронул ни базу, ни Telegram.
 */
describe("лимит потока на приёме вебхуков (#186)", () => {
  it("запрос сверх окна получает 429 вместо 401 — отказ до HMAC и до записи", async () => {
    const body = JSON.stringify(payload({ submissionId: "sub-flood" }))
    const codes: number[] = []
    for (let i = 0; i < WEBHOOK_WINDOW.limit; i++) {
      codes.push((await route.POST(signedRequest(body, { sign: false }))).status)
    }
    expect([...new Set(codes)]).toEqual([401])

    const over = await route.POST(signedRequest(body, { sign: false }))
    expect(over.status).toBe(429)
    expect(over.headers.get("retry-after")).toMatch(/^[1-9]\d*$/)
    expect(await over.json()).toEqual({ error: RATE_LIMIT_MESSAGE })

    // Ни одной строки и ни одного сетевого вызова: потолок экономит ресурсы,
    // иначе это декорация, а не защита.
    expect(await prisma.lead.count()).toBe(0)
    expect(await prisma.activity.count()).toBe(0)
    expect(calls).toHaveLength(0)
  })

  it("окно считается по адресу: другой IP не наследует исчерпанный бюджет", async () => {
    const body = JSON.stringify(payload({ submissionId: "sub-flood2" }))
    for (let i = 0; i < WEBHOOK_WINDOW.limit; i++) {
      await route.POST(signedRequest(body, { sign: false, ip: "203.0.113.7" }))
    }
    expect((await route.POST(signedRequest(body, { sign: false, ip: "203.0.113.7" }))).status).toBe(429)
    expect((await route.POST(signedRequest(body, { sign: false, ip: "198.51.100.4" }))).status).toBe(401)
  })

  it("перебор адреса упирается в глобальный потолок", async () => {
    // Замер production-сервера: 34 POST с фиксированным адресом → 4×429, те же
    // 34 с новым `x-forwarded-for` в каждом → 0×429. Ключ по заголовку не может
    // быть единственной границей, поэтому у роута второе окно — на всё
    // приложение. Каждый адрес здесь уникален, то есть пер-айпишное окно вообще
    // не заполняется: 429 возможны только из-за глобального потолка.
    const body = JSON.stringify(payload({ submissionId: "sub-rotate" }))
    const statuses: number[] = []
    for (let i = 0; i < WEBHOOK_GLOBAL_WINDOW.limit + 5; i++) {
      const res = await route.POST(signedRequest(body, { sign: false, ip: `10.0.${(i >> 8) & 255}.${i & 255}` }))
      statuses.push(res.status)
      if (res.status === 429) await res.text()
    }
    const allowed = statuses.filter((s) => s === 401).length
    const blocked = statuses.filter((s) => s === 429).length
    expect(allowed).toBe(WEBHOOK_GLOBAL_WINDOW.limit)
    expect(blocked).toBe(5)
    expect(await prisma.lead.count()).toBe(0)
  })
})
