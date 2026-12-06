import { beforeAll, describe, expect, it } from "vitest"
import { prisma } from "@/lib/prisma"
import { makeCaller, resetDb } from "../helpers"
import { invoiceTotal } from "@/lib/money"

beforeAll(async () => {
  await resetDb()
})

describe("invoices.create", () => {
  it("номер присваивается автоматически и растёт", async () => {
    const caller = makeCaller("ADMIN")
    const first = await caller.invoices.create({
      items: [{ name: "Работы", qty: 2, price: 50000 }],
    })
    expect(first.number).toBe("INV-0001")

    const second = await caller.invoices.create({
      items: [{ name: "Ещё работы", qty: 1, price: 1000 }],
    })
    expect(second.number).toBe("INV-0002")
  })

  it("позиции сохраняются с суммой qty × price", async () => {
    const caller = makeCaller("ADMIN")
    const invoice = await caller.invoices.create({
      note: "Оплата в течение 5 дней",
      items: [
        { name: "Дизайн", qty: 1, price: 30000 },
        { name: "Вёрстка", qty: 3, price: 10000 },
      ],
    })
    expect(invoice.items).toHaveLength(2)
    // Своя плавающая сумма внутри теста — ровно тот класс, который вынесен в
    // @/lib/money: сверяем серверное поле и эталонную функцию, а не третью
    // реализацию арифметики.
    expect(invoiceTotal(invoice.items)).toBe(60000)
    expect(invoice.total).toBe(60000)
    expect(invoice.note).toBe("Оплата в течение 5 дней")
    expect(invoice.status).toBe("DRAFT")
  })
})

describe("invoices.create: целостность номеров (V26)", () => {
  it("серия создаёт уникальные возрастающие номера", async () => {
    const caller = makeCaller("ADMIN")
    // К этому моменту первый describe уже создал INV-0001…INV-0003.
    const fourth = await caller.invoices.create({
      items: [{ name: "Работы", qty: 1, price: 100 }],
    })
    expect(fourth.number).toBe("INV-0004")

    const fifth = await caller.invoices.create({
      items: [{ name: "Работы", qty: 1, price: 100 }],
    })
    expect(fifth.number).toBe("INV-0005")
    expect(fifth.number).not.toBe(fourth.number)
  })

  it("после удаления номера не конфликтуют (UNIQUE), счёт создаётся", async () => {
    const caller = makeCaller("ADMIN")
    const victim = await caller.invoices.create({
      items: [{ name: "Работы", qty: 1, price: 100 }],
    })
    await caller.invoices.delete({ id: victim.id })

    // Удалён последний номер — максимум уменьшился, номер можно выдать снова.
    // UNIQUE-конфликта быть не должно.
    const again = await caller.invoices.create({
      items: [{ name: "Работы", qty: 1, price: 100 }],
    })
    expect(again.number).toMatch(/^INV-\d{4}$/)
  })
})

describe("invoices.updateStatus", () => {
  it("PAID ставит paidAt, возврат в DRAFT сбрасывает", async () => {
    const caller = makeCaller("ADMIN")
    const invoice = await caller.invoices.create({
      items: [{ name: "Разработка", qty: 1, price: 45000 }],
    })

    const paid = await caller.invoices.updateStatus({ id: invoice.id, status: "PAID" })
    expect(paid.status).toBe("PAID")
    expect(paid.paidAt).not.toBeNull()

    const draft = await caller.invoices.updateStatus({ id: invoice.id, status: "DRAFT" })
    expect(draft.status).toBe("DRAFT")
    expect(draft.paidAt).toBeNull()
  })
})

describe("invoices.delete", () => {
  it("удаляет счёт вместе с позициями (cascade)", async () => {
    const caller = makeCaller("ADMIN")
    const invoice = await caller.invoices.create({
      items: [
        { name: "A", qty: 1, price: 1 },
        { name: "B", qty: 2, price: 2 },
      ],
    })
    await caller.invoices.delete({ id: invoice.id })
    const found = await caller.invoices.getById({ id: invoice.id })
    expect(found).toBeNull()
  })

  it("регресс V22: VIEWER и MANAGER не могут удалять счёт (право только у ADMIN)", async () => {
    const admin = makeCaller("ADMIN")
    const invoice = await admin.invoices.create({
      items: [{ name: "A", qty: 1, price: 1 }],
    })
    await expect(
      makeCaller("VIEWER").invoices.delete({ id: invoice.id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(
      makeCaller("MANAGER").invoices.delete({ id: invoice.id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    // Счёт пережил обе попытки и удаляется только админом
    expect(await admin.invoices.getById({ id: invoice.id })).not.toBeNull()
  })
})

describe("invoices.getById", () => {
  it("несуществующий счёт — null", async () => {
    const caller = makeCaller("VIEWER")
    expect(await caller.invoices.getById({ id: "ghost" })).toBeNull()
  })
})

/**
 * Итог хранится в колонке `total` (W4), а не пересобирается на каждый рендер:
 * список его отдаёт без `items`, печать — из позиций. Значит расходимость
 * «список ↔ печать» — это дефект записи, и ловить его обязан тест на одной и
 * той же строке. Тест выше (позиции сохраняются с суммой qty × price) считает
 * итог из `items` локально и проходит даже при `total = 0` — проверено мутацией
 * M39, поэтому ниже стоит сравнение именно с колонкой.
 */
describe("invoices: сохранённый итог = суммы позиций (W4)", () => {
  it("колонка total заполнена при создании", async () => {
    const caller = makeCaller("ADMIN")
    const created = await caller.invoices.create({
      items: [
        { name: "Дизайн", qty: 1, price: 30000 },
        { name: "Вёрстка", qty: 3, price: 10000 },
      ],
    })
    expect(created.total).toBe(60000)
  })

  it("список, деталь и сумма строк называют одно число", async () => {
    const caller = makeCaller("ADMIN")
    const created = await caller.invoices.create({
      items: [
        { name: "Консультация", qty: 2, price: 1234.56 },
        { name: "Правки", qty: 1, price: 0.05 },
      ],
    })
    const detail = await caller.invoices.getById({ id: created.id })
    const list = await caller.invoices.getAll({})
    const row = list.items.find((invoice) => invoice.id === created.id)

    expect(row, "новых счетов нет в списке — фильтр страницы ломается").toBeDefined()
    expect(row?.total).toBe(detail.total)
    expect(detail.total).toBe(invoiceTotal(detail.items))
  })
})

describe("invoices.create: нумерация после удаления (V39)", () => {
  it("не пытается занять номер существующего счёта и не уходит в ретраи", async () => {
    // Чистим счета, чтобы номера были плотными и баг «count + 1» был
    // детерминированным: 0001, 0002, 0003 → удалили 0002 → счёт 0004.
    await prisma.invoiceItem.deleteMany()
    await prisma.invoice.deleteMany()
    const caller = makeCaller("ADMIN")
    const make = () =>
      caller.invoices.create({ items: [{ name: "Работы", qty: 1, price: 100 }] })

    expect((await make()).number).toBe("INV-0001")
    const second = await make()
    expect(second.number).toBe("INV-0002")
    expect((await make()).number).toBe("INV-0003")

    await caller.invoices.delete({ id: second.id })
    const next = await make()
    expect(next.number).toBe("INV-0004")

    const numbers = (await caller.invoices.getAll()).items.map((invoice) => invoice.number)
    expect(new Set(numbers).size).toBe(numbers.length)
  })
})

describe("invoices.create: гонка за номер", () => {
  it("восемь параллельных create дают восемь подряд идущих номеров", async () => {
    // SKILL называл эту гонку невоспроизводимой. Она воспроизводится и в одном
    // процессе: несколько create успевают прочитать один и тот же максимум до
    // записи, проигравший упирается в P2002 и обязан ретраиться с пересчётом
    // (createInvoiceWithNumber). Нетривиальность доказана мутацией attempts
    // 3 -> 1: с одной попыткой тест краснеет на первом же конфликте.
    // Свой чистый старт — как в кейсе V39 ниже: плотная серия обязательна,
    // иначе тест зависел бы от номеров, которые раздал предыдущий describe.
    await prisma.invoiceItem.deleteMany()
    await prisma.invoice.deleteMany()
    const caller = makeCaller("ADMIN")
    const made = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        caller.invoices.create({ items: [{ name: "Гонка " + index, qty: 1, price: 100 }] })
      )
    )
    const numbers = made.map((invoice) => invoice.number).sort()
    expect(new Set(numbers).size, "дубли номеров: " + numbers.join(" ")).toBe(8)
    expect(numbers).toEqual(
      Array.from({ length: 8 }, (_, index) => `INV-${String(index + 1).padStart(4, "0")}`)
    )
    expect(await prisma.invoice.count()).toBe(8)
    for (const invoice of made) {
      expect(invoice.total).toBe(100)
    }
  })
})

/**
 * Счёт, выставленный по сделке, — денежный документ: удаление сделки не имеет
 * права уносить его с собой. `Invoice_dealId_fkey` стоит в ON DELETE SET NULL,
 * но гейт обязан быть на живом пути, а не на тексте схемы: перевод связи на
 * Cascade — или `deals.delete`, который сам почистит счета, — прошли бы мимо
 * остальных тестов, потому что в relations.test.ts связка deal ↔ invoice не
 * покрыта вовсе.
 */
describe("invoices: связь со сделкой", () => {
  it("create с dealId читается обратно вместе со сделкой", async () => {
    const admin = makeCaller("ADMIN")
    const deal = await admin.deals.create({ title: "Сделка под счёт" })
    const invoice = await admin.invoices.create({
      dealId: deal.id,
      items: [{ name: "Работы", qty: 2, price: 25000 }],
    })

    const detail = await admin.invoices.getById({ id: invoice.id })
    expect(detail?.deal?.id).toBe(deal.id)
    expect(detail?.total).toBe(50000)

    const row = (await admin.invoices.getAll({})).items.find(
      (item) => item.id === invoice.id
    )
    expect(row?.deal?.id).toBe(deal.id)
  })

  it("create с несуществующим dealId отбивается на BAD_REQUEST и не пишет строку", async () => {
    const admin = makeCaller("ADMIN")
    // Внутри $transaction внешний ключ может всплыть не тем кодом, что на
    // прямом create, поэтому проверяется и ответ, и отсутствие записи.
    await expect(
      admin.invoices.create({
        dealId: "ghost-deal",
        items: [{ name: "Работы", qty: 1, price: 100 }],
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })

    expect(await prisma.invoice.count({ where: { dealId: "ghost-deal" } })).toBe(0)
  })

  it("удаление сделки оставляет счёт и итог, снимая только связь", async () => {
    const admin = makeCaller("ADMIN")
    const deal = await admin.deals.create({ title: "Сделка под удаление" })
    const invoice = await admin.invoices.create({
      dealId: deal.id,
      items: [{ name: "Работы", qty: 3, price: 1000 }],
    })
    expect(invoice.total).toBe(3000)

    await admin.deals.delete({ id: deal.id })

    const after = await prisma.invoice.findUnique({ where: { id: invoice.id } })
    expect(after, "удаление сделки стёрло денежный документ").not.toBeNull()
    expect(after?.dealId).toBeNull()
    expect(after?.total).toBe(3000)
    expect(await prisma.invoiceItem.count({ where: { invoiceId: invoice.id } })).toBe(1)

    const row = (await admin.invoices.getAll({})).items.find(
      (item) => item.id === invoice.id
    )
    expect(row, "счёт пропал из списка после удаления сделки").toBeDefined()
    expect(row?.deal).toBeNull()
  })
})
