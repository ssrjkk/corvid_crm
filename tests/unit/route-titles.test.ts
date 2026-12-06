import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { TAB_SUFFIX, navGroups, navItems, sectionLabelFor } from "@/lib/nav"

/**
 * Гейт заголовков вкладок: у каждого раздела свой `document.title`.
 *
 * Что ломалось: `title.template` в корневом `layout.tsx` есть, а заполнять
 * `title` было негде — 13 разделов и страница входа держали дефолт «Corvid —
 * CRM для фриланса». Для человека, который держит открытыми воронку, счета и
 * задачи, вкладки неразличимы: ни переключить, ни закрепить по названию.
 * Опасность в том, что выглядит целым — лендинг-то с правильным заголовком, и
 * red-теста на «разделы без своего заголовка» не было.
 *
 * Поэтому проверка двусторонняя: каждый адрес из `navGroups` обязан иметь
 * свой `layout.tsx` с `navTitle(...)`, заголовки обязаны быть разными, а
 * источник названия — один (меню), чтобы переименование пункта не оставляло
 * вкладку с прежним словом.
 */

const APP = path.join(process.cwd(), "src", "app")

function readLayout(...segments: string[]): string | null {
  const p = path.join(APP, ...segments, "layout.tsx")
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null
}

/** `navTitle("/deals")` / `tabTitle("/tasks/board")` из текста layout-а. */
function titleCall(src: string): { fn: string; href: string } | null {
  const m = src.match(/\b(navTitle|tabTitle)\("([^"]+)"\)/)
  return m ? { fn: m[1], href: m[2] } : null
}

describe("каждый раздел имеет свой заголовок вкладки", () => {
  it("для каждого адреса меню есть layout с заголовком этого адреса", () => {
    const bad: string[] = []
    for (const item of navItems) {
      const src = readLayout("(dashboard)", ...item.href.replace(/^\//, "").split("/"))
      if (!src) {
        bad.push(`${item.href}: нет layout.tsx`)
        continue
      }
      const call = titleCall(src)
      if (!call) {
        bad.push(`${item.href}: заголовок не из navTitle/tabTitle`)
        continue
      }
      if (call.href !== item.href) {
        bad.push(`${item.href}: ${call.fn}(${call.href})`)
        continue
      }
      // Глубина имеет значение: шаблон корневого макета действует только на
      // детей того макета, что задал title. Вложенный раздел обязан собирать
      // вкладку сам — иначе он молча теряет бренд (замер /tasks/board).
      const nested = item.href.slice(1).includes("/")
      if (nested && call.fn !== "tabTitle") bad.push(`${item.href}: вложенный раздел через ${call.fn}`)
      if (!nested && call.fn !== "navTitle") bad.push(`${item.href}: раздел через ${call.fn}`)
    }
    expect(bad, `вкладки собраны неверно: ${bad.join("; ")}`).toEqual([])
  })

  it("заголовки разделов не повторяются", () => {
    const titles = navItems.map((item) => sectionLabelFor(item.href))
    expect(titles.length).toBe(navItems.length)
    expect(new Set(titles).size, "два раздела называются одинаково").toBe(titles.length)
  })

  it("страницы входа и регистрации названы явно", () => {
    const signIn = readLayout("(auth)", "sign-in")
    const signUp = readLayout("(auth)", "sign-up")
    expect(signIn).not.toBeNull()
    expect(signUp).not.toBeNull()
    expect(signIn).toMatch(/title: "Вход"/)
    expect(signUp).toMatch(/title: "Регистрация"/)
  })

  it("корневой шаблон и хвост вложенных вкладок — одна литера", () => {
    const root = fs.readFileSync(path.join(APP, "layout.tsx"), "utf8")
    expect(root).toMatch(/default: "Corvid — CRM для фриланса"/)
    const template = root.match(/template: "([^"]+)"/)?.[1] ?? null
    expect(template, "в корневом макете нет title.template").not.toBeNull()
    // Два способа собрать заголовок (шаблон Next для детей и `tabTitle` для
    // внуков) обязаны совпадать дословно: иначе `/deals` и `/tasks/board`
    // отличаются хвостом, и это не видно ни на одном экране по отдельности.
    expect(template).toBe(`%s${TAB_SUFFIX}`)
  })

  it("каждый раздел принадлежит группе меню (анти-вакуум)", () => {
    const groups = navGroups.map((g) => g.items.length)
    expect(navGroups.length).toBeGreaterThanOrEqual(4)
    expect(groups.reduce((a, b) => a + b, 0)).toBe(navItems.length)
  })

  it("гейт видит выпавший, чужой и неверно собранный заголовок (самопроверка)", () => {
    const cases = [
      `export const metadata = { title: navTitle("/leads") }`,
      `export const metadata = { title: "Заявки" }`,
      `export const metadata = { title: tabTitle("/tasks/board") }`,
      `export const metadata = { title: navTitle("/deals") }`,
    ].map(titleCall)
    expect(cases.map((c) => c?.href ?? null)).toEqual(["/leads", null, "/tasks/board", "/deals"])
    expect(cases.map((c) => c?.fn ?? null)).toEqual(["navTitle", null, "tabTitle", "navTitle"])
    // Подсадка: layout «Заявок» указывает на чужой адрес, а вложенный раздел
    // собран через navTitle — обе ошибки ловит первый тест, а не ревью.
    expect(cases[3]!.href).not.toBe("/leads")
    const nestedWrong = titleCall(`export const metadata = { title: navTitle("/tasks/board") }`)
    expect(nestedWrong).toEqual({ fn: "navTitle", href: "/tasks/board" })
  })
})
