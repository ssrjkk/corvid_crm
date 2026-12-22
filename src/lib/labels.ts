import { format } from "date-fns"
import { ru } from "date-fns/locale"

export const dealStatusLabels: Record<string, string> = {
  OPEN: "Открыта",
  WON: "Выиграна",
  LOST: "Проиграна",
}

export const taskStatusLabels: Record<string, string> = {
  TODO: "К выполнению",
  IN_PROGRESS: "В работе",
  REVIEW: "На проверке",
  DONE: "Выполнено",
  CANCELLED: "Отменена",
}

export const priorityLabels: Record<string, string> = {
  LOW: "Низкий",
  MEDIUM: "Средний",
  HIGH: "Высокий",
  URGENT: "Срочный",
}

export const projectStatusLabels: Record<string, string> = {
  PLANNING: "Планирование",
  IN_PROGRESS: "В работе",
  // «На проверке», а не «Проверка»: состояние, а не действие. Карточка проекта,
  // фильтр списка и CSV-колонка обязаны называть один статус одними словами —
  // раньше фильтр писал «На проверке», а бейдж той же строки «Проверка».
  REVIEW: "На проверке",
  COMPLETED: "Завершён",
  ON_HOLD: "Приостановлен",
  CANCELLED: "Отменён",
}

/**
 * Пункты фильтра статуса: пустой пункт + метки перечисления в порядке карты.
 * Нужен, чтобы `items` селекта и его `<SelectItem>`-ы брались из одного
 * объекта: страницы держали по две переписанные копии подписей, и «Отменено»
 * уживалось с «Отменена» на одном экране.
 */
export function statusFilterItems(
  labels: Record<string, string>,
  allLabel = "Все статусы",
): Record<string, string> {
  return { ALL: allLabel, ...labels }
}

export const activityTypeLabels: Record<string, string> = {
  NOTE: "Заметка",
  CALL: "Звонок",
  EMAIL: "Письмо",
  MEETING: "Встреча",
  MESSAGE: "Сообщение",
  OTHER: "Другое",
}

export const leadStatusLabels: Record<string, string> = {
  NEW: "Новая",
  QUALIFIED: "Квалифицирована",
  CONVERTED: "Конвертирована",
  LOST: "Отклонена",
}

export function formatDate(value?: Date | string | null) {
  if (!value) return "—"
  const date = new Date(value)
  // Битая строка — прочерк, а не RangeError «Invalid time value» посреди карточки.
  if (Number.isNaN(date.getTime())) return "—"
  return new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date)
}

function two(value: number) {
  return String(value).padStart(2, "0")
}

/**
 * Date-only поля (срок задачи, дедлайн и старт проекта, срок оплаты счёта)
 * приходят из <input type="date"> и лежат в базе как полночь UTC, то есть их
 * календарный день задан В ГРИНВИЧЕ. Локальное чтение такого мгновенного
 * значения съедает сутки на запад от UTC: дедлайн «05.12» показывается как
 * «04.12», хотя та же строка в форме и в CSV остаётся «2026-12-05».
 * Якорь — полдень ЛОКАЛЬНОЙ зоны на каноническом дне: любой локальный
 * форматёр (Intl, date-fns) попадёт в тот же день в любом смещении.
 */
export function dateOnlyAnchor(value: Date | string): Date {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return date
  return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 12)
}

/** Date-only поле в экранном виде «дд.мм.гггг». */
export function formatDateOnly(value?: Date | string | null) {
  if (!value) return "—"
  const anchor = dateOnlyAnchor(value)
  return Number.isNaN(anchor.getTime()) ? "—" : formatDate(anchor)
}

/** Date-only поле для CSV и <input type="date">: «гггг-мм-дд» канонического дня. */
export function isoDateOnly(value?: Date | string | null) {
  if (!value) return ""
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ""
  return `${date.getUTCFullYear()}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())}`
}

/**
 * Метка времени (createdAt/updatedAt) для CSV: тот же календарный день, что
 * пользователь видит на экране. UTC-срез даты режет день по Гринвичу, и записи,
 * созданные с полуночи до ~03:00 по Москве, уезжают в «вчера».
 */
export function isoLocalDay(value?: Date | string | null) {
  if (!value) return ""
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ""
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

/**
 * Фильтр «создана с … по …»: границы сравниваются с КАЛЕНДАРНЫМ ДНЁМ записи —
 * ровно с тем числом, что печатают экран и CSV (isoLocalDay). Сравнение
 * мгновенных значений с `new Date("ГГГГ-ММ-ДД")` ставило границу «с» на полночь
 * UTC, а границу «по» — на локальный конец суток: две границы в разных поясах
 * теряли утренние записи дня «с» в UTC+3 и пропускали чужие в западных поясах
 * (проверено гейтом W4 на трёх зонах).
 *
 * Пустая граница = диапазон не ограничен с этой стороны.
 */
export function dayInRange(day: string, from = "", to = "") {
  if (from && day < from) return false
  if (to && day > to) return false
  return true
}

/**
 * Те же сутки, что фильтрует `dayInRange`, но в виде границ-мгновений для
 * серверного `where` (W4). Фильтрация переехала на сервер, а сервер не знает,
 * в каком поясе сидит браузер: клиент сам переводит свои «ГГГГ-ММ-ДД» в
 * абсолютные границы, и сервер сравнивает мгновенные значения. Формат
 * «ГГГГ-ММ-ДДT00:00:00» без смещения парсится как локальное время (в отличие от
 * date-only формы «ГГГГ-ММ-ДД», которую спецификация кладёт на UTC) — на этом держится
 * эквивалентность с прежним клиентским фильтром. Верхняя граница — локальная
 * полночь следующих суток и в окне она ИСКЛЮЧЕНА (`createdLt`, а не `createdLte`):
 * запись ровно в 00:00:00.000 принадлежит уже новым суткам, и инклюзивная
 * граница вернула бы её в «вчера». Дата берётся сложением дня в локальном
 * поясе, а не `+86400000 мс`: в переходах через летнее время сутки длятся 23
 * или 25 часов.
 */
export function localDayBounds(from = "", to = ""): {
  createdGte?: string
  createdLt?: string
} {
  const bounds: { createdGte?: string; createdLt?: string } = {}
  if (from) bounds.createdGte = new Date(`${from}T00:00:00`).toISOString()
  if (to) {
    const [year, month, day] = to.split("-").map(Number)
    bounds.createdLt = new Date(year, month - 1, day + 1).toISOString()
  }
  return bounds
}

/**
 * Календарный месяц мгновенного значения В ПОЯСРЕ ЗРИТЕЛЯ: «ГГГГ-ММ».
 *
 * `toISOString().slice(0, 7)` режет месяц по Гринвичу: сделка, закрытая
 * 31.12 23:00Z, на карточке (formatDate — локальная дата браузера) читается
 * как «Закрыта: 01.01.2027», а на графике выручки уезжала в декабрь. Пояс
 * приходит от клиента так же, как день в getTaskWidgets (W3): сервер своего
 * пояса за зрителя не знает.
 */
const monthFormatters = new Map<string, Intl.DateTimeFormat>()

export function monthKeyInZone(value: Date | string, timeZone = "UTC") {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ""
  let format = monthFormatters.get(timeZone)
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit" })
    // Название пояса приходит из запроса: кэш обязан иметь потолок, иначе
    // набор произвольных строк разрастается в памяти процесса.
    if (monthFormatters.size > 64) monthFormatters.clear()
    monthFormatters.set(timeZone, format)
  }
  const parts = format.formatToParts(date)
  const year = parts.find((part) => part.type === "year")?.value ?? ""
  const month = (parts.find((part) => part.type === "month")?.value ?? "").padStart(2, "0")
  return `${year}-${month}`
}

const MONTH_KEY = /^(\d{4})-(\d{2})$/

/**
 * Календарный день мгновенного значения В ПОЯСРЕ ЗРИТЕЛЯ: «ГГГГ-ММ-ДД».
 *
 * Нужен серверной CSV-выгрузке (W4): строки считает сервер, а колонка «Создана»
 * обязана совпасть с числом на карточке, иначе выгрузка снова разойдётся с
 * экраном на сутки — ровно тот дефект, который закрывал W2. `isoLocalDay` для
 * этого не годится: он берёт пояс процесса, а у сервера он не зритель.
 * Потолок кэша форматов — как у `monthKeyInZone`: название пояса приходит из
 * запроса, и произвольные строки не должны разращать память процесса.
 */
const dayFormatters = new Map<string, Intl.DateTimeFormat>()

export function dayKeyInZone(value?: Date | string | null, timeZone = "UTC") {
  if (!value) return ""
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ""
  let format = dayFormatters.get(timeZone)
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", { timeZone })
    if (dayFormatters.size > 64) dayFormatters.clear()
    dayFormatters.set(timeZone, format)
  }
  // en-CA печатает «ГГГГ-ММ-ДД»; через formatToParts — потому что в некоторых
  // сборках ICU порядок частей всё же отличается, а порядок обязан быть каноничным.
  const parts = format.formatToParts(date)
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? ""
  const day = pick("day").padStart(2, "0")
  const month = pick("month").padStart(2, "0")
  return `${pick("year")}-${month}-${day}`
}


function monthIndex(key: string) {
  const parts = MONTH_KEY.exec(key)
  if (!parts) return null
  const year = Number(parts[1])
  const month = Number(parts[2])
  if (month < 1 || month > 12) return null
  return year * 12 + (month - 1)
}

/**
 * Все месяцы от «ГГГГ-ММ» до «ГГГГ-ММ» включительно — чтобы ось графика была
 * непрерывной: без нулевого месяца линия тянет январь прямо в март, и «в
 * феврале выручки не было» становится невидимым (тот же класс молчаливого
 * усечения, что у списка задач без сноски — W3).
 *
 * Потолок — 240 месяцев: закрытые даты приходят из базы, и один выдуманный год
 * не должен превращать ось в десятитысячный массив; за потолком возвращается
 * пустой список, то есть остаётся только то, что реально есть в данных.
 */
export function monthRange(from: string, to: string, cap = 240): string[] {
  const start = monthIndex(from)
  const end = monthIndex(to)
  if (start === null || end === null || end < start || end - start + 1 > cap) return []
  const keys: string[] = []
  for (let index = start; index <= end; index++) {
    keys.push(`${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`)
  }
  return keys
}

/**
 * Первое мгновение месяца «ГГГГ-ММ» в поясе зрителя.
 *
 * Нужен агрегатам выручки: окно `[начало, начало следующего месяца)` считается
 * в поясе, а SQLite не знает IANA-поясов. Ключ месяца монотонен по времени,
 * поэтому бинарный поиск по нему точен до миллисекунды и не зависит от
 * переходов DST (полночь первого числа в некоторых поясах не существует).
 * Окно ±36 часов вокруг UTC-полуночи покрывает любой реальный смещение пояса.
 */
export function monthStartInZone(month: string, timeZone = "UTC"): Date | null {
  const index = monthIndex(month)
  if (index === null) return null
  const wall = Date.UTC(Math.floor(index / 12), index % 12, 1)
  let lo = wall - 36 * 60 * 60 * 1000
  let hi = wall + 36 * 60 * 60 * 1000
  // Инвариант: lo ещё в прошлом месяце, hi уже в нужном (или позже).
  if (monthKeyInZone(new Date(lo), timeZone) >= month) return null
  if (monthKeyInZone(new Date(hi), timeZone) < month) return null
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2)
    if (monthKeyInZone(new Date(mid), timeZone) >= month) hi = mid
    else lo = mid
  }
  return new Date(hi)
}

/** Ключ месяца «ГГГГ-ММ» в экранном виде: «нояб. 2026». Битый ключ — прочерк. */
export function formatMonthLabel(month?: string | null) {
  if (!month) return "—"
  const parts = MONTH_KEY.exec(month)
  if (!parts || monthIndex(month) === null) return "—"
  return format(new Date(Number(parts[1]), Number(parts[2]) - 1, 1), "LLL yyyy", { locale: ru })
}

/**
 * «Срок оплаты до 05.12» покрывает весь день 05.12, а не его полночь: счёт
 * просрочен, только когда канонический день закончился.
 */
export function isPastDateOnly(value?: Date | string | null, at: Date = new Date()) {
  if (!value) return false
  const anchor = dateOnlyAnchor(value)
  if (Number.isNaN(anchor.getTime())) return false
  const endOfDay = new Date(anchor)
  endOfDay.setHours(23, 59, 59, 999)
  return endOfDay.getTime() < at.getTime()
}

export function formatMoney(value: unknown, currency = "RUB") {
  const amount = Number(value || 0)
  // Битые данные (NaN/Infinity из повреждённого Decimal) — прочерк, а не "NaN ₽".
  if (!Number.isFinite(amount)) return "—"
  if (currency === "RUB") {
    return new Intl.NumberFormat("ru-RU", {
      style: "currency",
      currency: "RUB",
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    }).format(amount)
  }
  return `${amount.toLocaleString("ru-RU")} ${currency}`
}

/**
 * Компактный формат денег для осей графиков (V31): «80 т.» вместо «80 000»,
 * «1,2 млн» вместо «1 200 000». Полный формат — в Tooltip (formatMoney).
 */
export function formatCompactMoney(value: number) {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toLocaleString("ru-RU", {
      maximumFractionDigits: 1,
    })} млн`
  }
  if (value >= 1_000) {
    return `${Math.round(value / 1_000)} т.`
  }
  return String(value)
}

export const userRoleLabels: Record<string, string> = {
  ADMIN: "Администратор",
  MANAGER: "Менеджер",
  VIEWER: "Наблюдатель",
}

export const stageKindLabels: Record<string, string> = {
  OPEN: "В процессе",
  WON: "Успех",
  LOST: "Провал",
}

export const invoiceStatusLabels: Record<string, string> = {
  DRAFT: "Черновик",
  SENT: "Выставлен",
  PAID: "Оплачен",
  CANCELLED: "Отменён",
}

/**
 * Журнал действий (P1). Подписи живут рядом с остальными словарями: экран
 * журнала не изобретает второй словарь, а неизвестный код показывается как
 * есть — тихая подмена «Действие» скрыла бы новую мутацию без подписи.
 */
export const auditActionLabels: Record<string, string> = {
  "activity.delete": "Удалена активность",
  "company.delete": "Удалена компания",
  "contact.delete": "Удалён контакт",
  "custom_field.delete": "Удалено поле",
  "deal.delete": "Удалена сделка",
  "invoice.delete": "Удалён счёт",
  "project.delete": "Удалён проект",
  "stage.delete": "Удалён этап",
  "task.delete": "Удалена задача",
  "user.create": "Создан сотрудник",
  "user.activate": "Включён аккаунт",
  "user.deactivate": "Отключён аккаунт",
  "user.role": "Изменена роль",
  "user.password_change": "Сменён свой пароль",
  "user.password_reset": "Сброшен пароль",
  "user.sessions_revoke": "Завершены сессии",
}

export const auditEntityLabels: Record<string, string> = {
  Activity: "Активность",
  Company: "Компания",
  Contact: "Контакт",
  CustomField: "Поле",
  Deal: "Сделка",
  Invoice: "Счёт",
  Project: "Проект",
  PipelineStage: "Этап",
  Task: "Задача",
  User: "Сотрудник",
}

// Единый источник семантики бейджей (мягкая заливка + текст того же тона).
// Текст подобран по WCAG-контрасту 4.5:1+ на своей подложке (axe-core гейт):
// emerald-700 = 4.65 на emerald-500/15 (600 давал 3.16 — ловилось a11y-гейтом
// как гонка загрузки), amber-800 = 6.08 на chart-4/20. Тёмные варианты на
// dark-подложках и так >6:1 — не тронуты.
// className === "" означает нейтральный статус → рендерить <Badge variant="secondary">.
export const SOFT_SUCCESS_BADGE =
  "border-transparent bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
export const SOFT_ERROR_BADGE = "border-transparent bg-destructive/15 text-destructive"
export const SOFT_WORK_BADGE = "border-transparent bg-primary/15 text-primary"
export const SOFT_WAIT_BADGE =
  "border-transparent bg-chart-4/20 text-amber-800 dark:text-amber-300"

export type BadgeSpec = { label: string; className: string }

// Тон приоритета задачи (текст, не бейдж): срочное — destructive, высокое — янтарь.
// HIGH: text-chart-4 читался на белой карточке 2.26:1 (FAIL) — янтарь-палитра
// даёт 5.03 (light) / 12.02 (dark), тот же ход, что у WAIT-бейджа.
export function priorityToneClass(priority: string): string {
  if (priority === "URGENT") return "text-destructive"
  if (priority === "HIGH") return "text-amber-700 dark:text-amber-300"
  return "text-muted-foreground"
}

export function dealBadge(status: string): BadgeSpec {
  if (status === "WON") return { label: dealStatusLabels.WON, className: SOFT_SUCCESS_BADGE }
  if (status === "LOST") return { label: dealStatusLabels.LOST, className: SOFT_ERROR_BADGE }
  return { label: dealStatusLabels[status] ?? status, className: "" }
}

export function invoiceBadge(status: string): BadgeSpec {
  if (status === "PAID")
    return { label: invoiceStatusLabels.PAID, className: SOFT_SUCCESS_BADGE }
  if (status === "SENT")
    return { label: invoiceStatusLabels.SENT, className: SOFT_WORK_BADGE }
  if (status === "CANCELLED")
    return { label: invoiceStatusLabels.CANCELLED, className: SOFT_ERROR_BADGE }
  return { label: invoiceStatusLabels[status] ?? status, className: "" }
}

export function projectBadge(status: string): BadgeSpec {
  if (status === "COMPLETED")
    return { label: projectStatusLabels.COMPLETED, className: SOFT_SUCCESS_BADGE }
  if (status === "CANCELLED")
    return { label: projectStatusLabels.CANCELLED, className: SOFT_ERROR_BADGE }
  if (status === "IN_PROGRESS")
    return { label: projectStatusLabels.IN_PROGRESS, className: SOFT_WORK_BADGE }
  if (status === "REVIEW" || status === "ON_HOLD")
    return { label: projectStatusLabels[status] ?? status, className: SOFT_WAIT_BADGE }
  return { label: projectStatusLabels[status] ?? status, className: "" }
}

export function taskBadge(status: string): BadgeSpec {
  if (status === "DONE")
    return { label: taskStatusLabels.DONE, className: SOFT_SUCCESS_BADGE }
  if (status === "IN_PROGRESS")
    return { label: taskStatusLabels.IN_PROGRESS, className: SOFT_WORK_BADGE }
  if (status === "REVIEW")
    return { label: taskStatusLabels.REVIEW, className: SOFT_WAIT_BADGE }
  if (status === "CANCELLED")
    return { label: taskStatusLabels.CANCELLED, className: SOFT_ERROR_BADGE }
  return { label: taskStatusLabels[status] ?? status, className: "" }
}

export function leadBadge(status: string): BadgeSpec {
  if (status === "CONVERTED")
    return { label: leadStatusLabels.CONVERTED, className: SOFT_SUCCESS_BADGE }
  if (status === "QUALIFIED")
    return { label: leadStatusLabels.QUALIFIED, className: SOFT_WORK_BADGE }
  if (status === "LOST")
    return { label: leadStatusLabels.LOST, className: SOFT_ERROR_BADGE }
  return { label: leadStatusLabels[status] ?? status, className: "" }
}
