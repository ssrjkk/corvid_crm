import { z } from "zod"
import { lineTotal } from "@/lib/money"
import { LIST_PAGE_DEFAULT, LIST_PAGE_MAX } from "@/lib/list-limits"

/**
 * V31 «ВВОД»: переиспользуемые схемы валидации входа tRPC.
 *
 * До V31: whitespace-заголовки ("   ") проходили z.string().min(1),
 * у строк не было лимитов вообще (в БД уходили мегабайты),
 * value принимал отрицательные суммы, а битые date-строки доезжали
 * до new Date() → Invalid Date → «Внутренняя ошибка» вместо тоста.
 *
 * Все сообщения — на русском: их показывает errorFormatter (V25),
 * zod-локаль подставляет русские дефолты для остальных случаев.
 * Правка в этом файле распространяется на все роутеры сразу.
 */

export const LIMITS = {
  /** Заголовки/названия (сделки, задачи, этапы, позиции счёта). */
  title: 200,
  /** Длинные тексты (описания, содержание активностей). */
  text: 2000,
  /** Заметки к счетам. */
  note: 1000,
  /** Телефоны. */
  phone: 64,
  /** Короткие имена (фамилия, должность). */
  shortName: 120,
  /** RFC-максимум email. */
  email: 254,
  /** Сайт компании (без проверки формата — «grafit.studio» валиден). */
  website: 200,
  /** Адрес компании. */
  address: 300,
  /** Строка тегов сделки. */
  tags: 500,
  /** Позиций в счёте. */
  invoiceItems: 100,
  /** Верхняя граница суммы: 1 триллион. */
  money: 1_000_000_000_000,
  /** Значение одного кастомного поля (V32). */
  customFieldValue: 1000,
  /** Название кастомного поля. */
  customFieldLabel: 100,
  /** Кастомных полей на одну сущность в одном запросе. */
  customFieldValues: 100,
} as const

/** Стандартный заголовок (сделки, задачи): обрезка пробелов + 1..200. */
export const titleSchema = requiredText("название")

/**
 * Деньги не грубее копейки. Целочисленный путь в @/lib/money эквивалентен
 * точной десятильной арифметике только при ≤2 знаках после точки: 1.505 шт.
 * дали бы в множителе 151 копейку, и строка потеряла бы часть копеек.
 *
 * Проверка по записи числа, а не zod `.multipleOf(0.01)`: тот считает остаток от
 * деления float, и 19.99 % 0.01 — не 0, то есть валидная сумма отклонялась бы.
 * Для |v| < 1e21 String() пишет десятичную запись без показателя, поэтому
 * «1e-7» сюда не проходит — и правильно: это грубее копеек.
 */
function notFinerThanKopeck(value: number): boolean {
  return /^\d+(\.\d{1,2})?$/.test(String(value))
}

/** Деньги: неотрицательная конечная сумма (NaN z.number() отсекает сам). */
export const moneySchema = z
  .number()
  .min(0, "Сумма не может быть отрицательной")
  .max(LIMITS.money, "Сумма слишком велика")
  .refine(notFinerThanKopeck, "Сумма — не грубее копейки")

/**
 * Обязательный текст с обрезкой пробелов. «   » больше не проходит
 * как валидный заголовок — раньше min(1) пропускал whitespace-мусор.
 */
export function requiredText(label: string, max: number = LIMITS.title) {
  return z
    .string()
    .trim()
    .min(1, `Укажите ${label}`)
    .max(max, `${label[0]?.toUpperCase() ?? ""}${label.slice(1)} — до ${max} символов`)
}

/** Опциональный текст с лимитом (описания, заметки). */
export function optionalText(max: number = LIMITS.text) {
  return z.string().trim().max(max, `Текст — до ${max} символов`).optional()
}

/** Опциональный обнуляемый текст (описания в update-путях). */
export function optionalNullableText(max: number = LIMITS.text) {
  return optionalText(max).nullable()
}

/** Email: обрезка, RFC-лимит; пустая строка по-прежнему означает «нет». */
export const emailSchema = z
  .string()
  .trim()
  .max(LIMITS.email, `Email — до ${LIMITS.email} символов`)
  .email("Некорректный email")
  .optional()
  .or(z.literal(""))

/** Обязательный email для аккаунта (регистрация/создание пользователя). */
export const requiredEmailSchema = z
  .string()
  .trim()
  .max(LIMITS.email, `Email — до ${LIMITS.email} символов`)
  .email("Некорректный email")

/** Пароль аккаунта: тот же минимум, что был у формы регистрации. */
export const passwordSchema = z
  .string()
  .min(8, "Пароль — не короче 8 символов")
  .max(128, "Пароль — не длиннее 128 символов")

/**
 * Частые пароли: короткий локальный список вместо внешнего сервиса утечек.
 * Точное сравнение по нижнему регистру — это дешёвый отсев очевидного,
 * а не оценка стойкости.
 */
const COMMON_PASSWORDS = new Set([
  "password",
  "password1",
  "12345678",
  "123456789",
  "qwerty123",
  "qwertyuiop",
  "admin123",
  "letmein1",
  "iloveyou",
  "welcome1",
  "changeme",
  "corvid123",
])

/**
 * Проблема пароля с учётом личности владельца или `null`, если её нет.
 *
 * Пароль не должен повторять то, что о владельце знает любой: local-part
 * email или слова имени. Порог длины (3 для email, 4 для имени) отсекает
 * случайные совпадения коротких токенов. Сообщение показывается как есть,
 * поэтому оно на русском и без подробностей о самом пароле.
 */
export function passwordProblem(
  password: string,
  identity: { email?: string | null; name?: string | null } = {},
): string | null {
  const lower = password.toLowerCase()
  if (COMMON_PASSWORDS.has(lower)) {
    return "Пароль слишком распространённый — придумайте другой"
  }
  const local = identity.email?.split("@")[0]?.trim().toLowerCase()
  if (local && local.length >= 3 && lower.includes(local)) {
    return "Пароль не должен содержать email"
  }
  const tokens = (identity.name ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u)
  if (tokens.some((token) => token.length >= 4 && lower.includes(token))) {
    return "Пароль не должен содержать имя"
  }
  return null
}

/** Телефон: только лимит — форматов слишком много для регексов. */
export const phoneSchema = z
  .string()
  .trim()
  .max(LIMITS.phone, `Телефон — до ${LIMITS.phone} символов`)
  .optional()

/** Короткие имена: фамилия, должность. */
export const shortTextSchema = z
  .string()
  .trim()
  .max(LIMITS.shortName, `До ${LIMITS.shortName} символов`)
  .optional()

/** Сайт компании: только лимит, без URL-проверки («grafit.studio» валиден). */
export const websiteSchema = z
  .string()
  .trim()
  .max(LIMITS.website, `Сайт — до ${LIMITS.website} символов`)
  .optional()

/** Адрес компании. */
export const addressSchema = z
  .string()
  .trim()
  .max(LIMITS.address, `Адрес — до ${LIMITS.address} символов`)
  .optional()

/** Строка тегов сделки. */
export const tagsSchema = z
  .string()
  .trim()
  .max(LIMITS.tags, `Теги — до ${LIMITS.tags} символов`)
  .optional()

/** Обнуляемые теги для update-путей. */
export const optionalNullableTagsSchema = tagsSchema.nullable()

/**
 * Дата-строка: «2026-11-17» ок, «не дата» — русский тост вместо
 * Invalid Date → Prisma-краша → «Внутренняя ошибка».
 */
export const dateStringSchema = z
  .string()
  .refine((s) => !Number.isNaN(new Date(s).getTime()), "Некорректная дата")

/** Опциональная дата-строка (create-пути; роутер конвертирует в Date). */
export const optionalDateStringSchema = dateStringSchema.optional()

/** Опциональная обнуляемая дата-строка (update-пути; null = снять дату). */
export const optionalNullableDateStringSchema = dateStringSchema
  .optional()
  .nullable()

/**
 * Календарный день «ГГГГ-ММ-ДД» — то, что лежит в date-only колонках и что
 * клиент видит на экране. Отличается от dateStringSchema тем, что время сюда
 * не пускают: «2026-11-30T23:00:00» — это мгновенное значение, и окно из него
 * снова разъезжается по часовым поясам.
 *
 * Несуществующий день проверяется круговым чтением, а не new Date(): Node
 * переносит «2026-02-30T00:00:00Z» в 2 марта вместо Invalid Date, так что
 * наивный refine пропускал выдуманную дату (поймано гейтом W3).
 */
export const isoDaySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Формат дня: ГГГГ-ММ-ДД")
  .refine((s) => {
    const [year, month, day] = s.split("-").map(Number)
    const date = new Date(Date.UTC(year, month - 1, day))
    return (
      date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    )
  }, "Такого дня не существует")

/**
 * Часовой пояс зрителя (IANA-имя вроде «Europe/Moscow»): месячная ось графика
 * обязана резать месяцы по тому же поясу, в котором экран печатает даты (W5).
 * Проходят только имена, которые знает ICU: иначе Intl.DateTimeFormat бросает
 * RangeError уже в группировке, и вместо графика пользователь видит
 * «Внутренняя ошибка».
 */
export const timeZoneSchema = z
  .string()
  .trim()
  .min(1, "Укажите часовой пояс")
  .max(64, "Название часового пояса слишком длинное")
  .refine((zone) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: zone })
      return true
    } catch {
      return false
    }
  }, "Неизвестный часовой пояс")
  .optional()

/**
 * Цвет этапа: hex вида #RRGGBB (данные пользователя из <input type=color>,
 * задокументированное исключение). Раньше принималась любая строка.
 */
export const hexColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, "Цвет — hex вида #RRGGBB")
  .optional()

/** Позиция счёта: имя с лимитом, qty > 0 не грубее сотых, цена ≥ 0 не грубее копейки. */
export const invoiceItemSchema = z
  .object({
    name: requiredText("наименование позиции"),
    qty: z
      .number()
      .positive("Количество — больше нуля")
      .max(1_000_000, "Количество слишком велико")
      .refine(notFinerThanKopeck, "Количество — не грубее сотых")
      .default(1),
    price: moneySchema.default(0),
  })
  // Итог счёта хранится в колонке (W4), и backfill считает его в копейках:
  // CAST(qty*price*100 AS INTEGER) выше 9,22·10¹⁸ SQLite не отклоняет, а молча
  // насыщает до i64-max (замер на better-sqlite3: 1e6×1e12 → 9223372036854776000).
  // Граница суммы позиции держит произведение копеек под этим насыщением.
  // Совпадения с SQL-округлением тут не предполагается: ROUND(qty*price, 2)
  // округляет уже потерянное в двоичной дроби произведение и на домене «не грубее
  // копейки» расходится с lineTotal в 37 случаях из 4000 (замер), поэтому
  // колонку пересчитывает миграция целыми копейками, а не ROUND().
  .refine(
    (item) => lineTotal(item) <= LIMITS.money,
    `Сумма позиции — не больше ${LIMITS.money}`,
  )

/** Позиции счёта: минимум одна, максимум — лимит ресурса. */
export const invoiceItemsSchema = z
  .array(invoiceItemSchema)
  .min(1, "Добавьте хотя бы одну позицию")
  .max(LIMITS.invoiceItems, `Не больше ${LIMITS.invoiceItems} позиций в счёте`)

/**
 * Значения кастомных полей (V32 «Универсальность»): приходит с формы сырыми
 * строками — тип/варианты SELECT проверяются на сервере против определений
 * полей (см. src/server/custom-fields.ts), здесь — только общие границы.
 */
export const customFieldValuesSchema = z
  .array(
    z.object({
      fieldId: z.string().min(1),
      value: z
        .string()
        .max(LIMITS.customFieldValue, `Значение поля — до ${LIMITS.customFieldValue} символов`),
    })
  )
  .max(LIMITS.customFieldValues, `Не больше ${LIMITS.customFieldValues} полей`)

/**
 * Границы списка (W4). До этой правки все девять `getAll` отдавали таблицы
 * целиком: 10 000 сделок = 10 000 объектов в JSON, в кэше React Query и в
 * `useMemo` каждой фильтрации. Потолок — не «вежливая подсказка», а часть
 * контракта: превышение ОТКЛОНЯЕТСЯ (не подрезается молча), иначе тест
 * предельного размера нельзя было бы доказать мутацией.
 *
 * `LIST_PAGE_MAX` = 200: ровно столько, сколько нужно пикерам связей
 * (компания/контакт/сделка в форме счёта), и в ~8 раз меньше худшего замера.
 */
// Сами числа — в @/lib/list-limits: их читают и клиентские компоненты.
/** Пагинация списка: обе границы опциональны, у обеих есть дефолт в схеме. */
export const listPageSchema = z.object({
  take: z
    .number()
    .int("take — целое число")
    .min(1, "take — не меньше 1")
    .max(LIST_PAGE_MAX, `За раз — не больше ${LIST_PAGE_MAX} записей`)
    .default(LIST_PAGE_DEFAULT),
  skip: z.number().int("skip — целое число").min(0, "skip — не меньше 0").default(0),
})

/**
 * Денежный диапазон фильтра списка. `moneySchema` сам по себе обязателен,
 * поэтому здесь — именно опциональная граница, а не «0 = нет фильтра»:
 * ноль — осмысленная сумма, и смешивать её с «поле пустое» нельзя.
 */
export const amountRangeSchema = z.object({
  amountGte: moneySchema.optional(),
  amountLte: moneySchema.optional(),
})

/**
 * Границы-мгновения для фильтра по метке времени (createdAt). Клиент считает их
 * из СВОИХ локальных суток (`localDayBounds` в @/lib/labels): сравнение
 * `isoLocalDay(createdAt)` с date-only строкой работало в часовом поясе браузера,
 * и перенос фильтра на сервер обязан сохранить те же сутки, а не переписать их на
 * UTC-срез — иначе вернётся дефект W4 (утренние записи уезжали в «вчера»).
 */
export const instantRangeSchema = z.object({
  createdGte: optionalDateStringSchema,
  createdLt: optionalDateStringSchema,
})

/**
 * Строка поиска списка (W4): только лимит и обрезка — поиск не обязан быть
 * валидным адресом или датой, пустая строка означает «фильтра нет».
 */
export const searchSchema = z
  .string()
  .trim()
  .max(LIMITS.title, `Запрос поиска — до ${LIMITS.title} символов`)
  .optional()

/**
 * Запрос серверной CSV-выгрузки (W4). `take` сюда НЕ входит: потолок строк
 * назначает сервер (`EXPORT_ROW_MAX`), иначе клиент мог бы попросить «весь
 * экспорт» одним запросом. Пояс передаётся зрительский, потому что колонка
 * «Создана» обязана совпасть с числом на карточке (дефект W2), а серверного
 * пояса для этого мало.
 */
export const exportRequestSchema = z.object({ timeZone: timeZoneSchema.optional() })
