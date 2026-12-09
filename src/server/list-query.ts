import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { buildCsv, type CsvCell } from "@/lib/csv"
import { clampSkip, EXPORT_ROW_MAX } from "@/lib/list-limits"
import { listPageSchema } from "./validation"
import { CustomEntityType } from "@/generated/prisma/client"

export type ListInput = z.infer<typeof listPageSchema>

/** Дефолт страницы читается из самой схемы, а не дублирует константы. */
export const DEFAULT_PAGE: ListInput = listPageSchema.parse({})

/**
 * Проекция исполнителя в чужих списках: карточка задачи, задачи сделки и
 * проекта, справочник `users.assignable`.
 *
 * `include: { assignee: true }` возвращал строку пользователя целиком — почту,
 * роль, отметку об отключении. Это данные админа (`users.list`), а карточке
 * нужно только имя. Поля перечислены в одном месте, чтобы ни один список
 * сотрудников не «протёк» шире другого.
 */
export const assigneeSelect = {
  id: true,
  name: true,
} as const

/**
 * Проекция автора активности (лента, карточки компании/контакта/сделки):
 * интерфейс показывает только имя — `activity-timeline.tsx:44`. `include:
 * { user: true }` приносил ряд целиком, включая `role` и `disabledAt`: отметку
 * об отключении и уровень доступа человека, который видит список событий.
 */
export const authorSelect = {
  id: true,
  name: true,
} as const

/**
 * Проекция владельца сделки: карточка («Ответственный») показывает имя и почту,
 * и только их она имеет право получить. `email` — осознанное исключение из
 * `authorSelect`, а не приглашение добавить туда следующее поле.
 */
export const ownerSelect = {
  id: true,
  name: true,
  email: true,
} as const

/**
 * Ответ списка (W4). `total` — сколько строк подходит под фильтр ВСЕГО, а не
 * сколько приехало в этой странице: счётчик на экране обязан показывать его,
 * иначе «Всего 50» над списком из 10 000 сделок — ложь (долг PROMPT.md §3
 * «списки растут без предела»). `offset` — ОТКАКУЮ СТРОКУ ДЕЙСТВИТЕЛЬНО отдали:
 * запрос за концом таблицы возвращает последнюю законную страницу.
 */
export type ListResult<T> = {
  items: T[]
  total: number
  limit: number
  offset: number
}

/**
 * Одна страница и её общее число. `fetch` получает границы, `count` считает тот
 * же `where` без них; запросы идут параллельно, чтобы счётчик не удваивал
 * время ответа. `maxRows` — внешний потолок (экспорт), ограничивающий и `take`,
 * и фактическую выборку: сервер не может отдать больше, чем разрешено.
 */
export async function listPage<T>(
  input: ListInput | undefined,
  fetch: (page: { take: number; skip: number }) => Promise<T[]>,
  count: () => Promise<number>,
  maxRows = Number.POSITIVE_INFINITY,
): Promise<ListResult<T>> {
  const page = input ?? DEFAULT_PAGE
  const take = Math.min(page.take, maxRows)
  const [items, total] = await Promise.all([fetch({ take, skip: page.skip }), count()])
  // Просроченная страница: клиент помнит skip=250, а записей осталось 55 — он
  // смотрит на «записей нет» вместо последней страницы. Возвращаем законную
  // границу, но только когда страница действительно пуста: обычный листок
  // списка платит одним запросом, как платил.
  const offset = clampSkip(page.skip, take, total)
  const settled = items.length === 0 && offset !== page.skip ? await fetch({ take, skip: offset }) : items
  return { items: settled, total, limit: take, offset }
}

/**
 * Файл выгрузки: CSV собирается на сервере (W4), потому что список на экране —
 * уже только страница, а выгружать нужно все подходящие строки. `truncated`
 * обязана быть в ответе: без неё клиент молча выдавал бы 2000 строк из 10 000
 * за «весь экспорт».
 */
export type ExportResult = {
  filename: string
  csv: string
  rowCount: number
  total: number
  maxRows: number
  truncated: boolean
}

export function buildExport(input: {
  filename: string
  header: CsvCell[]
  rows: CsvCell[][]
  total: number
}): ExportResult {
  const rowCount = input.rows.length
  return {
    filename: input.filename,
    csv: buildCsv([input.header, ...input.rows]),
    rowCount,
    total: input.total,
    maxRows: EXPORT_ROW_MAX,
    truncated: input.total > rowCount,
  }
}

/**
 * Дописывает колонки кастомных полей к заголовку и строкам выгрузки (W4).
 * `rows[i]` обязана соответствовать `records[i]` — порядок задаёт вызывающий код,
 * и ровно поэтому строки считаются здесь, а не на странице: страница списка
 * отдаёт один экран, а в файл должны попасть все подходящие записи.
 */
export async function withCustomFieldColumns<T extends { id: string }>(input: {
  entityType: CustomEntityType
  records: T[]
  header: CsvCell[]
  rows: CsvCell[][]
}): Promise<{ header: CsvCell[]; rows: CsvCell[][] }> {
  const { fields, cellFor } = await customFieldColumns(
    input.entityType,
    input.records.map((record) => record.id),
  )
  return {
    header: [...input.header, ...fields.map((field) => field.label)],
    rows: input.rows.map((row, index) => [
      ...row,
      ...fields.map((field) => cellFor(input.records[index].id, field.id)),
    ]),
  }
}

/**
 * Заголовки и значения кастомных полей для выгрузки — ДВА запроса на всю
 * выборку, по одному на сущность (W4). Вариант «запрос на запись» даёт N+1:
 * 2000 сделок = 2000 обращений к базе, и ровно это план требует мерить.
 */
export async function customFieldColumns(
  entityType: CustomEntityType,
  recordIds: string[],
): Promise<{
  fields: { id: string; label: string }[]
  cellFor: (recordId: string, fieldId: string) => string
}> {
  const fields = await prisma.customField.findMany({
    where: { entityType },
    orderBy: { order: "asc" },
    select: { id: true, label: true },
  })
  if (fields.length === 0 || recordIds.length === 0) {
    return { fields, cellFor: () => "" }
  }

  const fieldIds = fields.map((field) => field.id)
  const where = { fieldId: { in: fieldIds } }
  const rows: { recordId: string; fieldId: string; value: string }[] =
    entityType === CustomEntityType.DEAL
      ? (
          await prisma.dealFieldValue.findMany({
            where: { ...where, dealId: { in: recordIds } },
            select: { dealId: true, fieldId: true, value: true },
          })
        ).map((r) => ({ recordId: r.dealId, fieldId: r.fieldId, value: r.value }))
      : entityType === CustomEntityType.COMPANY
        ? (
            await prisma.companyFieldValue.findMany({
              where: { ...where, companyId: { in: recordIds } },
              select: { companyId: true, fieldId: true, value: true },
            })
          ).map((r) => ({ recordId: r.companyId, fieldId: r.fieldId, value: r.value }))
        : (
            await prisma.contactFieldValue.findMany({
              where: { ...where, contactId: { in: recordIds } },
              select: { contactId: true, fieldId: true, value: true },
            })
          ).map((r) => ({ recordId: r.contactId, fieldId: r.fieldId, value: r.value }))

  const byRecord = new Map<string, Map<string, string>>()
  for (const row of rows) {
    const perField = byRecord.get(row.recordId) ?? new Map<string, string>()
    perField.set(row.fieldId, row.value)
    byRecord.set(row.recordId, perField)
  }

  return {
    fields,
    cellFor: (recordId, fieldId) => byRecord.get(recordId)?.get(fieldId) ?? "",
  }
}
