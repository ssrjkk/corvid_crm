import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"

/**
 * Гейт волны UI/state: экранное число не имеет права врать во время загрузки.
 *
 * Что ломалось: карточки дашборда («Сделки», «Контакты», «Проекты в работе») и
 * заголовки блоков настроек («Этапы воронки (0)», «Поля (DEAL): 0») показывали
 * ноль, пока запрос ещё в пути. Ноль при незакрытом запросе неотличим от «в CRM
 * правда ноль записей» — ровно тот же класс лжи, из-за которого списки уже
 * рисуют скелет, а не «ничего нет». Отказ запроса эти места уже закрывали
 * прочерком, загрузку — нет.
 *
 * Гейт статический: форма выражения (`? "—" :` без флага загрузки) видна в
 * исходнике; живое состояние проверено на собранном дереве — `e2e/crm.spec.ts`.
 */

const APP = path.join(process.cwd(), "src", "app")

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (entry.name.endsWith(".tsx")) out.push(full)
  }
  return out
}

/** `X || Y ? "—" : число` — вместе с условием, чтобы судить по обоим операндам. */
const PLACEHOLDER = /([A-Za-z_$][\w$]*(?:\s*\|\|\s*[A-Za-z_$][\w$]*)*)\s*\?\s*"—"\s*:/g
const LOADING = /loading|pending/i

function placeholders(source: string, label: string) {
  return [...source.matchAll(PLACEHOLDER)].map((m) => ({
    where: `${label}:${source.slice(0, m.index).split("\n").length}`,
    condition: m[1],
  }))
}

function screenPlaceholders() {
  return walk(APP).flatMap((file) =>
    placeholders(fs.readFileSync(file, "utf8"), path.relative(process.cwd(), file).replace(/\\/g, "/"))
  )
}

describe("экранные счётчики различают загрузку и ноль", () => {
  it("каждое экранное «—» стоит на условии загрузки", () => {
    const found = screenPlaceholders()
    // Анти-вакуум: выключи регулярку — нарушений не станет видно никогда.
    expect(found.length, "детектор не нашёл ни одного экранного прочерка").toBeGreaterThanOrEqual(7)
    const bad = found
      .filter((p) => !LOADING.test(p.condition))
      .map((p) => `${p.where}: ${p.condition}`)
    expect(bad, "счётчик показывает число, пока данные ещё в пути").toEqual([])
  })

  it("прочерк по одному лишь отказу запроса — тоже нарушение (самопроверка)", () => {
    const planted = `
      <CardTitle>Этапы воронки ({stagesFailed ? "—" : stages.length})</CardTitle>
      <div>{summary.totalDeals}</div>
      const openTasks = summaryFailed ? "—" : summary?.openTasks ?? 0
    `
    const hits = placeholders(planted, "planted")
    expect(hits.length, "подсадка не прошла в детектор").toBe(2)
    expect(hits.filter((h) => !LOADING.test(h.condition)).length).toBe(2)

    const fixed = placeholders('const x = stagesFailed || isLoading ? "—" : stages.length', "planted")
    expect(fixed.length, "исправленная форма не читается детектором").toBe(1)
    expect(LOADING.test(fixed[0].condition), "исправленная форма не проходит предикат").toBe(true)
  })
})
