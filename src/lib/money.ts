/**
 * Деньги — единственный источник денежной арифметики (V26 «Целостность»).
 *
 * Float-артефакты (0.1 × 3 = 0.30000000000000004) не должны гулять по
 * сводкам, строкам счёта и экспорту. Отображение рублей и так округляет Intl
 * (formatMoney из @/lib/labels), но суммы строк, итоги, сравнения и CSV
 * считаются только отсюда — чтобы Итого на печати был ровно суммой
 * напечатанных строк.
 *
 * Почему нельзя `Math.round(qty * price * 100) / 100`: само произведение
 * теряется в двоичной дроби до округления. Замер 4000 пар на домене «не грубее
 * копейки» против точного десятильного эталона: `Math.round` ошибался в 16
 * случаях, `ROUND(qty*price, 2)` в SQLite — в 37 (например 171.74 × 6374.75 =
 * 1094799.565, float даёт 1094799.56, эталон — .57). Поэтому строка считается
 * целыми копейками через BigInt, а не произведением float.
 *
 * Границы «не грубее копейки» держит moneySchema и invoiceItemSchema — вне
 * этого домена целочисленный путь не эквивалентен (0.001 шт. свернулся бы в 0),
 * и тесты на это тоже есть.
 */

/** Округление до копеек: ties по десятичной записи, а не по двоичной. */
export function roundMoney(value: number): number {
  if (!Number.isFinite(value)) return value
  const text = String(value)
  // Экспоненциальная запись (|v| ≥ 1e21 или < 1e-6) — вне денежного домена,
  // сдвиг запятой на ней не сделать, остаётся прежний float-путь.
  const scaled = text.includes("e") ? value * 100 : Number(`${text}e2`)
  return Math.round(scaled) / 100
}

export type MoneyItem = { qty: number; price: number }

/** Копейки целым числом. Значение грубее копейки сюда попадать не должно. */
function kopecks(value: number): number {
  return Math.round(value * 100)
}

/**
 * Сумма строки: (qty×100) × (price×100) / 100 в копейках, округление от нуля.
 * Оба множителя целые, поэтому произведение точно вплоть до границ схемы:
 * 1e6 × 1e12 — это 1e20 копеек, далеко за 2⁵³, поэтому арифметика BigInt, а не
 * Number. Literals `50n` здесь не пишутся: tsconfig таргетит ES2017, и для него
 * BigInt-литерал — ошибка компиляции.
 */
export function lineTotal(item: MoneyItem): number {
  const product = BigInt(kopecks(item.qty)) * BigInt(kopecks(item.price))
  return Number((product + BigInt(50)) / BigInt(100)) / 100
}

/** Итого счёта = сумма приведённых к копейкам строк (стандарт печатных счетов). */
export function invoiceTotal(items: readonly MoneyItem[]): number {
  const kopecksTotal = items.reduce(
    (sum, item) => sum + BigInt(kopecks(lineTotal(item))),
    BigInt(0),
  )
  return Number(kopecksTotal) / 100
}
