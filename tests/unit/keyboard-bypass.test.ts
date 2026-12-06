import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"

/**
 * Гейт обхода клавиатурой: ссылку-переход и подписанные landmarks видно по коду,
 * а не только по фокусу в браузере.
 *
 * Класс дефекта: axe считает наличие `<main>` достаточным для WCAG 2.4.1
 * (правило `bypass` проходит по любому region-мейнленду), поэтому страница без
 * перехода «к содержимому» остаётся зелёной. Пользователь при этом получает
 * тринадцать Tab-ов меню перед заголовком — на каждой странице. То же с
 * landmark-ами: `<nav>` без имени и группы ссылок в `<div>` axe не считает
 * нарушением, а скринридер объявляет их как «навигация» и «ссылка 1 из N» без
 * оглашения группы.
 *
 * Поведение проверяется в e2e (`crm.spec.ts`, «первый Tab ведёт в обходной
 * переход»), здесь — что якорь, цель и подпись не потерялись при правке
 * разметки: e2e падает на собранном сервере и молчит, пока билда нет.
 */

const SRC = path.join(process.cwd(), "src")
const DASH = fs.readFileSync(path.join(SRC, "app", "(dashboard)", "layout.tsx"), "utf8")
const NAV = fs.readFileSync(path.join(SRC, "components", "layout", "sidebar-nav.tsx"), "utf8")

describe("обход клавиатурой и подписи landmarks", () => {
  it("макет раздела даёт переход к содержимому и цель фокуса", () => {
    expect(DASH).toMatch(/href="#main"/)
    expect(DASH).toMatch(/<main\s+id="main"\s+tabIndex=\{-1\}/)
    expect(DASH, "переход обязан называться по-русски, как и остальной UI").toMatch(
      />\s*К основному содержимому\s*</
    )
  })

  it("меню разделов названо, группы — списки", () => {
    expect(NAV).toMatch(/<nav\s+aria-label="Разделы"/)
    expect(NAV).toMatch(/<ul\s+aria-label=\{group\.label\}/)
    expect(NAV).toMatch(/<li\s+key=\{item\.href\}/)
  })

  it("гейт видит голый main и безымянный nav (самопроверка)", () => {
    const planted = `<main className="flex-1"><nav className="px-3"><div><a href="/x">а</a></div></nav></main>`
    expect(/href="#main"/.test(planted)).toBe(false)
    expect(/<main\s+id="main"\s+tabIndex=\{-1\}/.test(planted)).toBe(false)
    expect(/<nav\s+aria-label="[^"]+"/.test(planted)).toBe(false)
    expect(/<ul\s+aria-label=/.test(planted)).toBe(false)
    // Позитивный контроль того же регулярки: исправленная форма обязана passing,
    // иначе проверка выше — декорация, а не гейт.
    const fixed = planted
      .replace('<main className="flex-1">', '<main id="main" tabIndex={-1} className="flex-1">')
      .replace('<nav className="px-3">', '<nav aria-label="Разделы" className="px-3">')
      .replace("<div>", '<ul aria-label="Продажи">')
    expect(/<main\s+id="main"\s+tabIndex=\{-1\}/.test(fixed)).toBe(true)
    expect(/<nav\s+aria-label="[^"]+"/.test(fixed)).toBe(true)
    expect(/<ul\s+aria-label=/.test(fixed)).toBe(true)
  })
})
