/** Окно мгновенных значений: структурный тип, совместимый с любым DateTimeFilter. */
type DateBounds = { gte?: Date; lt?: Date }
/** Окно суммы: совместимо с DecimalFilter и FloatFilter любой модели. */
type NumberBounds = { gte?: number; lte?: number }

/**
 * Строители фильтров для `getAll` (W4). Логика та же, что раньше сидела в
 * `useMemo` каждой страницы, — перенесена дословно, чтобы сервер отдавал ровно
 * тот набор строк, который показывал клиент. Эквивалентность проверена
 * гейтом `tests/server/list-filters.test.ts` на всём демо-датасете, а не на
 * одном примере.
 */

type InstantRange = { createdGte?: string; createdLt?: string }
type AmountRange = { amountGte?: number; amountLte?: number }

/**
 * Окно по метке времени. Границы присылает браузер уже абсолютными
 * (`localDayBounds` в @/lib/labels): сервер не знает пояса зрителя, а фильтр
 * обязан резать сутки так же, как их печатает экран. Верхняя граница —
 * ИСКЛЮЧЁННАЯ (`lt`): запись ровно в локальной полуночи следующих суток
 * принадлежит уже им, и инклюзивное `lte` вернуло бы её в предыдущий день.
 * Пустое окно возвращается как `undefined`, чтобы не подмешивать в `where`
 * `{ gte: undefined }`.
 */
export function createdAtWindow(input: InstantRange): DateBounds | undefined {
  const gte = input.createdGte ? new Date(input.createdGte) : undefined
  const lt = input.createdLt ? new Date(input.createdLt) : undefined
  return gte || lt ? { gte, lt } : undefined
}

/** Окно по сумме сделки: `amountGte = 0` обязан работать, поэтому `!== undefined`. */
export function valueWindow(input: AmountRange): NumberBounds | undefined {
  const gte = input.amountGte
  const lte = input.amountLte
  if (gte === undefined && lte === undefined) return undefined
  return { ...(gte === undefined ? {} : { gte }), ...(lte === undefined ? {} : { lte }) }
}

/**
 * Окно по каноническому date-only полю (срок задачи, дедлайн проекта). Границы
 * приходят днями «ГГГГ-ММ-ДД» и режут сутки в UTC — ровно так же, как их
 * печатает `isoDateOnly`: эти колонки хранят канонический день, а не мгновенное
 * значение зрителя, поэтому локальный пояс здесь только съел бы сутки.
 */
export function utcDayWindow(from?: string, to?: string) {
  const gte = from ? new Date(`${from}T00:00:00.000Z`) : undefined
  const lte = to ? new Date(`${to}T23:59:59.999Z`) : undefined
  return gte || lte ? { gte, lte } : undefined
}

/**
 * Подстроковый поиск по нескольким полям. SQLite регистронезависим только для
 * ASCII: `LIKE '%ром%'` не находит «Ром», поэтому запрос подставляется всеми
 * реалистичными формами регистра целиком на сервере. Остаточная дыра — записи,
 * сохранённые в смешанном регистре («рОМашка»): их не найдёт ни одна форма.
 * Парит с прежним клиентским `toLowerCase().includes()` проверяет гейт
 * `tests/server/list-filters.test.ts` на всём демо-датасете.
 */
export function searchOr(query: string | undefined, fields: string[]) {
  const raw = query?.trim()
  if (!raw) return undefined
  const forms = [...new Set([raw, raw.toLowerCase(), raw.toUpperCase(), titleCase(raw)])]
  return forms.flatMap((form) => fields.map((field) => ({ [field]: { contains: form } })))
}

function titleCase(value: string) {
  return value.charAt(0).toLocaleUpperCase() + value.slice(1).toLowerCase()
}
