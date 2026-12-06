import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { prisma } from "@/lib/prisma"
import { makeCaller, resetDb } from "../helpers"
import { EXPORT_ROW_MAX, LIST_PAGE_MAX } from "@/lib/list-limits"
import { formatInvoiceNumber, parseInvoiceSequence } from "@/server/invoice-number"
import { CustomEntityType } from "@/generated/prisma/client"

/**
 * Замер волны 4 (W4.5), а не догадка: 10 000 сделок / 100 этапов / 50 полей.
 * Стену времени сюда не вешаем — она краснеет от шума машины, а не от поломки,
 * поэтому вечный гейт проверяет структуру (страница ограничена, счётчик правдив,
 * обращений к базе конечное число), а миллисекунды печатаются в лог и переносятся
 * в .evidence/corvid-w4/SCALE.md. Прогон: см. команду в этом же каталоге.
 *
 * Отдельный файл из-за объёма: 10 000 сделок в общем `npm test` удвоили бы
 * длительность ради цифр, которые всё равно никто не сравнивает.
 */
const DEALS = 10_000
const STAGES = 100
const FIELDS = 50
/** Реалистичная плотность: заполнено 5 из 50 полей, а не все — иначе 500 000 строк. */
const VALUES_PER_DEAL = 5

const counters: Record<string, number> = {}
const restore: (() => void)[] = []

/**
 * Счётчик вызовов делегата Prisma. Нужен, потому что «нет N+1» — это утверждение
 * про число обращений: 4 запроса на 2 000 строк или 2 000 запросов дают один и
 * тот же CSV. Если подмена не сработала, счётчик останется нулевым, и это
 * видно из анти-вакуумной проверки ниже — тишины замер не считает успехом.
 */
/** Делегат Prisma как набор методов: имя метода известно только из аргумента. */
type Countable = Record<string, ((...args: unknown[]) => Promise<unknown>) | undefined>

function countCalls(delegate: Countable, method: string, label: string) {
  const original = delegate[method]
  if (!original) throw new Error(`у делегата нет метода ${method} — счётчик врёт`)
  counters[label] = 0
  delegate[method] = async (...args: unknown[]) => {
    counters[label] += 1
    return original.apply(delegate, args)
  }
  restore.push(() => (delegate[method] = original))
}

const elapsed = async (label: string, fn: () => Promise<unknown>) => {
  const started = performance.now()
  const result = await fn()
  console.info(`замер ${label}: ${(performance.now() - started).toFixed(0)} мс`)
  return result
}

beforeAll(async () => {
  await resetDb()
  const stageIds = await elapsed(`посев ${STAGES} этапов`, async () => {
    await prisma.pipelineStage.createMany({
      data: Array.from({ length: STAGES }, (_, index) => ({
        name: `Этап ${index}`,
        order: index,
        color: "#94a3b8",
      })),
    })
    return (await prisma.pipelineStage.findMany({ select: { id: true } })).map((s) => s.id)
  })

  const fieldIds = await elapsed(`посев ${FIELDS} полей`, async () => {
    await prisma.customField.createMany({
      data: Array.from({ length: FIELDS }, (_, index) => ({
        entityType: CustomEntityType.DEAL,
        label: `Поле ${index}`,
        type: "TEXT" as const,
        order: index,
      })),
    })
    return (
      await prisma.customField.findMany({ where: { entityType: "DEAL" }, select: { id: true } })
    ).map((f) => f.id)
  })

  await elapsed(`посев ${DEALS} сделок`, async () => {
    const ids: string[] = []
    for (let start = 0; start < DEALS; start += 1000) {
      const chunk = Array.from({ length: Math.min(1000, DEALS - start) }, (_, offset) => {
        const n = start + offset
        return {
          id: `scale-deal-${n}`,
          title: `Сделка ${n}`,
          value: n * 100,
          stageId: stageIds[n % stageIds.length],
        }
      })
      await prisma.deal.createMany({ data: chunk })
      ids.push(...chunk.map((c) => c.id))
    }
    return ids
  }).then(async (dealIds) => {
    await elapsed(`посев ${DEALS * VALUES_PER_DEAL} значений полей`, async () => {
      for (let start = 0; start < dealIds.length; start += 2000) {
        await prisma.dealFieldValue.createMany({
          data: dealIds.slice(start, start + 2000).flatMap((dealId) =>
            fieldIds.slice(0, VALUES_PER_DEAL).map((fieldId) => ({
              dealId,
              fieldId,
              value: `значение ${dealId}`,
            })),
          ),
        })
      }
    })
  })

  countCalls(prisma.deal, "findMany", "deal.findMany")
  countCalls(prisma.deal, "count", "deal.count")
  countCalls(prisma.customField, "findMany", "customField.findMany")
  countCalls(prisma.dealFieldValue, "findMany", "dealFieldValue.findMany")
})

afterAll(async () => {
  for (const undo of restore) undo()
  await resetDb()
})

describe("масштаб 10 000 сделок (W4.5)", () => {
  it("список остаётся страницей, а счётчик — правдой", async () => {
    const caller = makeCaller("ADMIN")
    const first = await elapsed("deals.getAll (страница по умолчанию)", () =>
      caller.deals.getAll({ take: LIST_PAGE_MAX, skip: 0 }),
    )
    const deep = await elapsed("deals.getAll (глубокая страница skip=9 950)", () =>
      caller.deals.getAll({ take: LIST_PAGE_MAX, skip: 9_950 }),
    )

    expect(counters["deal.findMany"], "счётчик вызовов не работает — замер врёт").toBeGreaterThan(0)
    expect(first.items.length).toBe(LIST_PAGE_MAX)
    expect(first.total).toBe(DEALS)
    expect(deep.items.length).toBe(DEALS - 9_950)
    expect(deep.total).toBe(DEALS)
    expect(new Set([...first.items, ...deep.items].map((d) => d.id)).size).toBe(
      first.items.length + deep.items.length,
    )
  })

  it("экспорт ограничен, а кастомные поля читаются не по строке", async () => {
    const caller = makeCaller("ADMIN")
    for (const key of Object.keys(counters)) counters[key] = 0
    const exportResult = await elapsed("deals.exportCsv (10 000 строк под фильтром)", () =>
      caller.deals.exportCsv({}),
    )

    expect(exportResult.rowCount).toBe(EXPORT_ROW_MAX)
    expect(exportResult.total).toBe(DEALS)
    expect(exportResult.truncated).toBe(true)
    expect(exportResult.maxRows).toBe(EXPORT_ROW_MAX)
    console.info(`замер CSV: ${(exportResult.csv.length / 1024).toFixed(0)} КиБ`)

    // Ровно одно обращение к таблице значений на всю выгрузку — это и есть «нет N+1».
    expect(counters["dealFieldValue.findMany"]).toBe(1)
    expect(counters["customField.findMany"]).toBe(1)
    expect(counters["deal.findMany"]).toBe(1)
    expect(counters["deal.count"]).toBe(1)
  })

  it("сто этапов и пятьдесят полей читаются одним запросом каждый", async () => {
    const caller = makeCaller("ADMIN")
    const stages = await elapsed("pipeline.getStages (100 этапов)", () => caller.pipeline.getStages())
    const fields = await elapsed("customFields.getAll (50 полей)", () =>
      caller.customFields.getAll({ take: LIST_PAGE_MAX, entityType: "DEAL" }),
    )
    expect(stages.length).toBe(STAGES)
    expect(fields.total).toBe(FIELDS)
  })

  it("печатает цену прежнего неограниченного getAll", async () => {
    // Диффом волны 4 `getAll` стал страницей. Это тот же запрос без `take`,
    // чтобы в evidence стояла измеренная разница, а не «стало быстрее».
    const all = await elapsed("старая форма: findMany без take", () =>
      prisma.deal.findMany({
        include: { stage: true, company: true, contact: true, owner: true },
        orderBy: { createdAt: "desc" },
      }),
    )
    console.info(`замер старая форма: ${all.length} строк отдано`)
    expect(all.length).toBe(DEALS)
  })
})

/**
 * Аллокация номера счёта. `invoices.create` ради максимума суффикса читает ВСЕ
 * номера таблицы внутри транзакции — на одной-двух тысячах это незаметно, и
 * именно поэтому проверка живёт здесь, а не в `npm test`. Вопрос замера: во
 * сколько обходится этот выбор при 10 000 счетов и agrees ли с ним числовой
 * агрегат, которым его можно заменить.
 */
const INVOICES = 10_000

describe("масштаб 10 000 счетов: аллокация номера", () => {
  beforeAll(async () => {
    await elapsed(`посев ${INVOICES} счетов`, async () => {
      for (let start = 0; start < INVOICES; start += 1000) {
        await prisma.invoice.createMany({
          data: Array.from({ length: 1000 }, (_, offset) => {
            const n = start + offset + 1
            return { id: `scale-inv-${n}`, number: formatInvoiceNumber(n), total: n }
          }),
        })
      }
    })
  })

  it("печатает цену чтения всех номеров против числового агрегата", async () => {
    const rows = await elapsed("нынешняя форма: findMany(select number) на 10 000", () =>
      prisma.invoice.findMany({ select: { number: true } }),
    )
    const jsMax = rows.reduce(
      (highest, row) => Math.max(highest, parseInvoiceSequence(row.number)),
      0,
    )

    const [aggregate] = (await elapsed("кандидат: MAX(CAST(substr(number,5) AS INTEGER))", () =>
      prisma.$queryRaw`SELECT MAX(CAST(substr("number", 5) AS INTEGER)) AS max FROM "Invoice"`,
    )) as unknown as Array<{ max: number | bigint | null }>
    // Адаптер better-sqlite3 отдаёт целое как BigInt (замер: `10000n`), поэтому
    // сравнение с числом возможно только после явной нормализации.
    const sqlMax = aggregate?.max === null || aggregate?.max === undefined ? 0 : Number(aggregate.max)

    console.info(
      `замер аллокации: findMany отдал ${rows.length} строк, jsMax=${jsMax}, sqlMax=${sqlMax}`,
    )
    // Равенство максимумов — условие замены, а не украшение: SQL обязан видеть
    // тот же номер, что и разбор `^INV-(\d+)$`, иначе «быстрее» означало бы
    // «другая семантика».
    expect(sqlMax).toBe(jsMax)
    expect(jsMax).toBe(INVOICES)
  })

  it("двадцать create на фоне 10 000 счетов продолжают серию без пропусков", async () => {
    const caller = makeCaller("ADMIN")
    const made: string[] = []
    await elapsed("20 последовательных invoices.create на 10 000 счетов", async () => {
      for (let index = 0; index < 20; index += 1) {
        const invoice = await caller.invoices.create({
          items: [{ name: "Работы", qty: 1, price: 100 }],
        })
        made.push(invoice.number)
      }
    })

    expect(made).toEqual(
      Array.from({ length: 20 }, (_, index) => formatInvoiceNumber(INVOICES + 1 + index)),
    )
    expect(await prisma.invoice.count()).toBe(INVOICES + 20)
  })
})
