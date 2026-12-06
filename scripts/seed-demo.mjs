import Database from "better-sqlite3"
import { hashPassword } from "better-auth/crypto"
import { readFileSync } from "node:fs"

/**
 * Сеан демонстрационных аккаунтов ПРЯМО В dev-БД (идемпотентно).
 * Хеш через better-auth/crypto — тот же формат salt:hash, что у
 * credential-аккаунтов better-auth (сверено: sign-in 200).
 *
 * Зачем не через sign-up API: API не может пересадить пароль
 * существующему аккаунту (422 USER_EXISTS) и требует запущенный сервер
 * с правильным BETTER_AUTH_URL. Прямая запись работает и в CI.
 *
 * Использование: npm run db:seed-demo
 * Переменные: DATABASE_URL (по умолчанию из .env, иначе file:./dev.db)
 */
const DB_URL =
  process.env.DATABASE_URL ??
  readFileSync(".env", "utf8").match(/^DATABASE_URL="?([^"\r\n]+)"?/m)?.[1] ??
  "file:./dev.db"
const DB_PATH = DB_URL.replace(/^file:/, "").trim()

const DEMO = [
  { name: "Тест Корвидов", email: "test@corvid.dev", password: "Test12345!", role: "ADMIN" },
  { name: "Тест Зритель", email: "viewer@corvid.dev", password: "Test12345!", role: "VIEWER" },
]

const now = () => new Date().toISOString().replace("Z", "+00:00")
const genId = () => crypto.randomUUID().replace(/-/g, "")

async function main() {
  const db = new Database(DB_PATH)
  let adminUserId

  for (const demo of DEMO) {
    const passwordHash = await hashPassword(demo.password)
    const stamp = now()

    const existing = db.prepare("SELECT id FROM user WHERE email = ?").get(demo.email)
    let userId
    if (existing) {
      userId = existing.id
      db.prepare(
        "UPDATE user SET name = ?, role = ?, updatedAt = ? WHERE id = ?"
      ).run(demo.name, demo.role, stamp, userId)
      console.log(`updated: ${demo.email}`)
    } else {
      userId = genId()
      db.prepare(
        "INSERT INTO user (id, name, email, emailVerified, image, role, createdAt, updatedAt) VALUES (?, ?, ?, 0, NULL, ?, ?, ?)"
      ).run(userId, demo.name, demo.email, demo.role, stamp, stamp)
      console.log(`created: ${demo.email}`)
    }

    const account = db
      .prepare("SELECT id FROM account WHERE userId = ? AND providerId = 'credential'")
      .get(userId)
    if (account) {
      db.prepare("UPDATE account SET password = ? WHERE id = ?").run(passwordHash, account.id)
    } else {
      db.prepare(
        "INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES (?, ?, 'credential', ?, ?, ?, ?)"
      ).run(genId(), userId, userId, passwordHash, stamp, stamp)
    }
    if (demo.role === "ADMIN") adminUserId = userId
  }

  // Демо-ДАННЫЕ для e2e и дашборда (идемпотентно: сеются ТОЛЬКО в пустые таблицы,
  // существующие данные не трогаются). Зачем: e2e в CI гоняется против свежей
  // ci.db — раньше e2e молча полагался на данные, накопленные в локальном dev.db,
  // и падал на пустой базе (INV-0001 нет → клик по таймауту; воронка пуста →
  // recharts-svg не рендерится → CSP-тест падает).
  const STAGES = [
    { name: "Новая", order: 0, color: "#94a3b8", kind: "OPEN" },
    { name: "Переговоры", order: 1, color: "#3b82f6", kind: "OPEN" },
    { name: "Договор", order: 2, color: "#f59e0b", kind: "OPEN" },
    { name: "Выиграна", order: 3, color: "#10b981", kind: "WON" },
    { name: "Проиграна", order: 4, color: "#ef4444", kind: "LOST" },
  ]

  let firstStageId
  const stageCount = db.prepare("SELECT COUNT(*) AS c FROM PipelineStage").get().c
  if (stageCount === 0) {
    const insertStage = db.prepare(
      'INSERT INTO PipelineStage (id, name, "order", color, kind, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    for (const stage of STAGES) {
      const id = genId()
      firstStageId ??= id
      insertStage.run(id, stage.name, stage.order, stage.color, stage.kind, now(), now())
    }
    console.log(`created: ${STAGES.length} этапов воронки`)
  } else {
    firstStageId = db.prepare('SELECT id FROM PipelineStage ORDER BY "order" ASC LIMIT 1').get()?.id
  }

  let demoDealId
  // Компания и контакт сеются ДО сделки, чтобы демо-сделка была связана с ними:
  // без строк в этих таблицах /companies, /contacts и /projects на свежей базе
  // пусты, и a11y-прогон карточек (e2e/a11y.spec.ts) нечего было бы открывать —
  // он падал на ожидании ссылки, а не на нарушении.
  let demoCompanyId
  const companyCount = db.prepare("SELECT COUNT(*) AS c FROM Company").get().c
  if (companyCount === 0) {
    demoCompanyId = genId()
    db.prepare(
      "INSERT INTO Company (id, name, email, phone, website, address, description, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(
      demoCompanyId,
      "Кофейня «Ромашка»",
      "hello@romashka.example",
      "+7 843 200-11-22",
      "romashka.example",
      "Казань, ул. Баумана, 44",
      "Сеть кофеен: нужен сайт, который принимает заявки на кейтеринг.",
      now(),
      now()
    )
    console.log("created: демо-компания")
  } else {
    demoCompanyId = db.prepare("SELECT id FROM Company ORDER BY createdAt ASC LIMIT 1").get()?.id
  }

  let demoContactId
  const contactCount = db.prepare("SELECT COUNT(*) AS c FROM Contact").get().c
  if (contactCount === 0) {
    demoContactId = genId()
    db.prepare(
      "INSERT INTO Contact (id, firstName, lastName, email, phone, position, companyId, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(
      demoContactId,
      "Вера",
      "Холодова",
      "vera@romashka.example",
      "+7 917 000-22-33",
      "Управляющая",
      demoCompanyId ?? null,
      now(),
      now()
    )
    console.log("created: демо-контакт")
  } else {
    demoContactId = db.prepare("SELECT id FROM Contact ORDER BY createdAt ASC LIMIT 1").get()?.id
  }

  const dealCount = db.prepare("SELECT COUNT(*) AS c FROM Deal").get().c
  if (dealCount === 0 && firstStageId) {
    demoDealId = genId()
    db.prepare(
      "INSERT INTO Deal (id, title, value, currency, status, stageId, companyId, contactId, ownerId, createdAt, updatedAt) VALUES (?, ?, ?, 'RUB', 'OPEN', ?, ?, ?, ?, ?, ?)"
    ).run(
      demoDealId,
      "Демо-сайт для «Ромашка»",
      150000,
      firstStageId,
      demoCompanyId ?? null,
      demoContactId ?? null,
      adminUserId,
      now(),
      now()
    )
    console.log("created: демо-сделка")
  } else {
    demoDealId = db.prepare("SELECT id FROM Deal ORDER BY createdAt ASC LIMIT 1").get()?.id
  }

  const invoiceCount = db.prepare("SELECT COUNT(*) AS c FROM Invoice").get().c
  if (invoiceCount === 0) {
    const invoiceId = genId()
    // `total` хранится (W4), и список/печать/сводка показывают именно его,
    // поэтому прямая вставка считает итог из тех же позиций, что добавляются
    // ниже. Копеечная арифметика повторяет целочисленный путь src/lib/money.ts
    // (произведение копеек, округление от нуля), а не произведение float:
    // сверку делает tests/server/seed-demo-idempotency.test.ts.
    const ITEMS = [
      { name: "Дизайн главной страницы", qty: 1, price: 30000 },
      { name: "Вёрстка и валидация", qty: 3, price: 10000 },
    ]
    const kopecks = (value) => Math.round(value * 100)
    const lineTotal = (item) =>
      Number((BigInt(kopecks(item.qty)) * BigInt(kopecks(item.price)) + BigInt(50)) / BigInt(100)) / 100
    const total =
      Number(ITEMS.reduce((sum, item) => sum + BigInt(Math.round(lineTotal(item) * 100)), BigInt(0))) / 100
    db.prepare(
      "INSERT INTO Invoice (id, number, status, issueDate, currency, total, note, companyId, dealId, createdAt, updatedAt) VALUES (?, 'INV-0001', 'DRAFT', ?, 'RUB', ?, ?, ?, ?, ?, ?)"
    ).run(
      invoiceId,
      now(),
      total,
      "Демо-счёт для проверки печатной формы",
      demoCompanyId ?? null,
      demoDealId ?? null,
      now(),
      now()
    )
    const insertItem = db.prepare(
      "INSERT INTO InvoiceItem (id, name, qty, price, position, invoiceId) VALUES (?, ?, ?, ?, ?, ?)"
    )
    for (const [position, item] of ITEMS.entries()) {
      insertItem.run(genId(), item.name, item.qty, item.price, position, invoiceId)
    }
    console.log("created: INV-0001 с двумя позициями")
  }

  // Демо-проект: /projects держит карточку записи из волны 3, и без строки в
  // таблице её нечем проверять. dealId обязательный и unique — проект живёт
  // ровно на одной сделке, поэтому берётся демо-сделка.
  const projectCount = db.prepare("SELECT COUNT(*) AS c FROM Project").get().c
  if (projectCount === 0 && demoDealId) {
    const deadline = new Date(Date.now() + 14 * 864e5).toISOString().replace("Z", "+00:00")
    db.prepare(
      "INSERT INTO Project (id, name, description, status, startDate, deadline, dealId, createdAt, updatedAt) VALUES (?, ?, ?, 'PLANNING', ?, ?, ?, ?, ?)"
    ).run(
      genId(),
      "Запуск сайта «Ромашка»",
      "Дизайн, вёрстка и подключение приёма заявок к CRM.",
      now(),
      deadline,
      demoDealId,
      now(),
      now()
    )
    console.log("created: демо-проект")
  }

  // Демо-лид: /leads раньше был пуст всегда — заявки создаёт только вебхук verso,
  // и ни e2e, ни человек в CI не видели страницу с данными. Формат meta — тот же
  // конверт, что пишет verso-webhook (parseSubmissionEvent).
  const leadCount = db.prepare("SELECT COUNT(*) AS c FROM Lead").get().c
  if (leadCount === 0) {
    const meta = JSON.stringify({
      formId: null,
      formSlug: "zayavka",
      formName: "Заявка на услугу",
      fields: {
        name: "Ирина Соколова",
        email: "irina@romashka.studio",
        phone: "+7 926 555-31-22",
        message: "Нужен редизайн лендинга и подключение приёма заявок.",
      },
    })
    db.prepare(
      "INSERT INTO Lead (id, sourceEventId, name, email, phone, telegram, message, meta, status, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, 'NEW', ?, ?)"
    ).run(
      genId(),
      "demo-submission-0001",
      "Ирина Соколова",
      "irina@romashka.studio",
      "+7 926 555-31-22",
      "Нужен редизайн лендинга и подключение приёма заявок.",
      meta,
      now(),
      now()
    )
    console.log("created: демо-лид")
  }

  // a11y-анкер заявки. Кнопка «В сделку» рендерится только у NEW/QUALIFIED, и без
  // всегда живой строки в списке аудит мерил /leads наугад: в волне 3 стресс-прогон
  // (--repeat-each=2) поймал на ней WCAG 2.5.3 (serious), а обычный зелёный прогон
  // её просто не видел — демо-лид к моменту скана уже был конвертирован спекой crm.
  // Отдельная строка, а не статус демо-лида: crm переводит «Ирину Соколову» через
  // NEW→QUALIFIED→CONVERTED в каждом прогоне, поэтому покрытие поверх этой гонки
  // не детерминировано.
  //
  // Вставляется по имени, а не по пустой таблице (в отличие от блока выше): заявка
  // единственная несёт детерминизм гейта, поэтому пересоздавать её после ручной
  // чистки — намерение. Дублирует только собственное имя, повторный запуск идемпотентен.
  const anchorName = "Пётр Галкин"
  const hasAnchor = db.prepare("SELECT 1 FROM Lead WHERE name = ?").get(anchorName)
  if (!hasAnchor) {
    db.prepare(
      "INSERT INTO Lead (id, sourceEventId, name, email, phone, telegram, message, meta, status, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, 'NEW', ?, ?)"
    ).run(
      genId(),
      "demo-submission-a11y",
      anchorName,
      "petr@galkin.demo",
      "+7 921 555-01-77",
      "Анкерная заявка: на неё опирается a11y-скан кнопки «В сделку».",
      JSON.stringify({
        formId: null,
        formSlug: "zayavka",
        formName: "Заявка на услугу",
        fields: { name: anchorName, email: "petr@galkin.demo" },
      }),
      now(),
      now()
    )
    console.log("created: a11y-анкер заявки")
  }

  db.close()
  console.log("seed ok")
}

main().catch((error) => {
  console.error("seed failed:", error instanceof Error ? error.message : error)
  process.exit(1)
})
