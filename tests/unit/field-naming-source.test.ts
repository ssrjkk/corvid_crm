import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"

/**
 * Гейт #165: ни один контрол формы не остаётся без имени.
 *
 * Что именно ломается в UI без этого гейта: Base UI рендерит SelectTrigger как
 * `<button role="combobox">`, и если у него нет ни id, ни aria-label, экранный
 * читатель объявляет «combobox» без названия — из 24 выпадающих списков выборки
 * подписанных не было ни одного. `<Label htmlFor>` без совпадающего id не
 * подписывает ничего (браузер ищет элемент по id в документе), а два одинаковых
 * литеральных id в одном файле означают, что подпись уезжает на первую найденную
 * пару и путается между полями.
 *
 * Гейт статический, потому что проверяемые свойства механические (атрибут есть /
 * такой id в файле есть / литерал не повторяется). Двойники *имён* в живом
 * дереве так не проверить: theme-toggle и custom-fields-editor дают один и тот
 * же литерал в двух взаимоисключающих ветках и в DOM остаются по одному узлу.
 * Это меряется в браузере — `e2e/field-naming.spec.ts`.
 *
 * Позитивные контролы обязательны: без них пустый список нарушений неотличим
 * от сломавшегося сканера (тот же класс дефекта, что с пустым контрастным
 * контрастным прогоном в e2e, где список нарушений пуст на зелёном дереве).
 */

const SRC = path.join(process.cwd(), "src")

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (entry.name.endsWith(".tsx")) out.push(full)
  }
  return out
}

const files = walk(SRC)
const rel = (file: string) => path.relative(SRC, file).replace(/\\/g, "/")
const read = (file: string) => fs.readFileSync(file, "utf8")

/**
 * Атрибуты тега `<Name …>`: от имени до закрывающей `>` нулевой глубины.
 * Кавычки и вложенные `{}` (строчные выражения, `=>`) не обрывают тег раньше
 * времени — иначе `onChange={(e) => …}` оставил бы в атрибутах хвост кода.
 */
function tagAttrs(text: string, name: string): { attrs: string; line: number; body: string }[] {
  const out: { attrs: string; line: number; body: string }[] = []
  const re = new RegExp(`<${name}(?=[\\s/>])`, "g")
  for (const match of text.matchAll(re)) {
    let i = (match.index ?? 0) + match[0].length
    let depth = 0
    let quote = ""
    let attrs = ""
    for (; i < text.length; i++) {
      const ch = text[i]
      if (quote) {
        if (ch === quote) quote = ""
        attrs += ch
        continue
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch
        attrs += ch
        continue
      }
      if (ch === "{") depth++
      if (ch === "}") depth--
      if (ch === ">" && depth === 0) break
      attrs += ch
    }
    // Внутренний текст нужен, чтобы отличить кнопку-иконку от кнопки с видимым
    // словом: у второй имя берётся из содержимого, и aria-label ей не обязателен.
    const selfClosed = attrs.endsWith("/")
    const close = selfClosed ? i : text.indexOf(`</${name}>`, i + 1)
    const body = selfClosed || close < 0 ? "" : text.slice(i + 1, close)
    out.push({ attrs, line: text.slice(0, match.index).split("\n").length, body })
  }
  return out
}

/**
 * Видимое слово внутри тега: разметка и `{}`-выражения вычтены.
 *
 * Посимвольно, а не регулярной срезкой тегов: такой фильтр CodeQL правомерно
 * считает неполным (`js/bad-tag-filter`), и он же реально режет не там — в
 * `<Icon path="a>b" />` первая `>` оказывается внутри строки атрибута. Кавычки и глубина считаются как в tagAttrs: необработанный хвост
 * атрибутов попал бы в «видимый текст» и молча оправдал безымянную иконку.
 */
function visibleText(body: string): string {
  let out = ""
  let depth = 0
  let quote = ""
  for (const ch of body) {
    if (depth > 0) {
      if (quote) {
        if (ch === quote) quote = ""
        continue
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch
        continue
      }
      if (ch === "<" || ch === "{") depth++
      else if (ch === ">" || ch === "}") depth--
      continue
    }
    if (ch === "<" || ch === "{") {
      depth++
      continue
    }
    if (!/\s/.test(ch)) out += ch
  }
  return out
}

const NAMED = /(?:^|\s)(?:id|aria-label|aria-labelledby)=/

const triggers = files.flatMap((file) =>
  tagAttrs(read(file), "SelectTrigger").map((tag) => ({ where: rel(file), ...tag })),
)
const confirmSites = files.flatMap((file) =>
  tagAttrs(read(file), "ConfirmDelete").map((tag) => ({ where: rel(file), ...tag })),
)
const iconButtons = files.flatMap((file) =>
  tagAttrs(read(file), "Button")
    .filter((tag) => /size="icon(?:-sm)?"/.test(tag.attrs))
    .map((tag) => ({ where: rel(file), ...tag })),
)
const labels = files.flatMap((file) => {
  const text = read(file)
  const hits: { where: string; target: string; line: number }[] = []
  for (const m of text.matchAll(/htmlFor=(?:"([^"]+)"|\{\s*([^}]+?)\s*\})/g)) {
    hits.push({
      where: rel(file),
      target: m[1] ? `#${m[1]}` : m[2],
      line: text.slice(0, m.index).split("\n").length,
    })
  }
  return hits
})

const tableHeads = files.flatMap((file) =>
  tagAttrs(read(file), "th").map((tag) => ({ where: rel(file), ...tag })),
)

/** Литеральные id: `id="…"`; выражения `id={…}` в этот счёт не входят. */
function literalIds(file: string): Map<string, number[]> {
  const map = new Map<string, number[]>()
  const text = read(file)
  for (const m of text.matchAll(/(?:^|\s)id="([^"]+)"/g)) {
    const line = text.slice(0, m.index).split("\n").length
    map.set(m[1], [...(map.get(m[1]) ?? []), line])
  }
  return map
}

describe("Каждый контрол назван (#165)", () => {
  it("сканер видит исходники и эталонную пару label↔id", () => {
    expect(files.length).toBeGreaterThan(40)
    // Реальные поверхности гейта: 24 триггера и десятки подписей. Нули здесь
    // означают сломанную грамматику сканера, а не чистый код.
    expect(triggers.length).toBeGreaterThanOrEqual(20)
    expect(labels.length).toBeGreaterThanOrEqual(30)
    expect(iconButtons.length).toBeGreaterThanOrEqual(20)
    // Замер этого прогона: все 21 button size="icon|icon-sm" в src/ — голые
    // иконки, то есть именно они и составляют нагрузку на вторую проверку.
    // Нулевой счётчик означал бы сломавшийся классификатор, а не чистый код.
    expect(iconButtons.filter((tag) => visibleText(tag.body) === "").length).toBeGreaterThanOrEqual(15)
    // Замер этого прогона: 6 шапок колонок — 5 в invoice-detail.tsx:171-175 и одна
    // в примитиве TableHead. Меньше пяти значит, что сканер перестал видеть `<th`.
    expect(tableHeads.length).toBeGreaterThanOrEqual(5)
    const deals = read(path.join(SRC, "app/(dashboard)/deals/page.tsx"))
    expect(deals).toContain('htmlFor="deals-status-filter"')
    expect(deals).toContain('id="deals-status-filter"')
  })

  it("каждый SelectTrigger назван: id, aria-label или aria-labelledby", () => {
    const unnamed = triggers
      .filter((tag) => !NAMED.test(tag.attrs))
      .map((tag) => `${tag.where}:${tag.line}`)
    expect(unnamed).toEqual([])
  })

  it("каждая htmlFor ссылается на id из этого же файла", () => {
    const byFile = new Map<string, string>()
    for (const file of files) byFile.set(rel(file), read(file))
    const broken = labels
      .filter((label) => {
        const text = byFile.get(label.where) ?? ""
        const needle = label.target.startsWith("#")
          ? `id="${label.target.slice(1)}"`
          : `id={${label.target}}`
        return !text.includes(needle)
      })
      .map((label) => `${label.where}:${label.line} → ${label.target}`)
    expect(broken).toEqual([])
  })

  it("литеральные id не повторяются внутри файла", () => {
    const dupes = files.flatMap((file) =>
      [...literalIds(file).entries()]
        .filter(([, lines]) => lines.length > 1)
        .map(([id, lines]) => `${rel(file)} → #${id} на строках ${lines.join(", ")}`),
    )
    expect(dupes).toEqual([])
  })

  it("классификатор различает голую иконку и кнопку со словом", () => {
    expect(visibleText('<Trash2 className="h-4 w-4" />')).toBe("")
    expect(visibleText("<Icon path=\"a>b\" />")).toBe("")
    expect(visibleText("<Foo>{a}{b}</Foo>")).toBe("")
    expect(visibleText("Удалить")).toBe("Удалить")
    expect(visibleText("{icon} Текст")).toBe("Текст")
    expect(visibleText("<Check />\n  Готово\n")).toBe("Готово")
  })

  it("иконки без текста названы; у ConfirmDelete с иконкой есть ariaLabel", () => {
    const unnamed = iconButtons
      // size="icon" — это не только иконка: mobile-nav и статус-строки дают
      // кнопку с видимым словом. Имя из текста считается валидным, поэтому
      // требуем явное имя только там, где текста нет.
      .filter((tag) => visibleText(tag.body) === "" && !/aria-(label|labelledby)=/.test(tag.attrs))
      .map((tag) => `${tag.where}:${tag.line}`)
    expect(unnamed).toEqual([])
    const iconConfirm = confirmSites
      .filter((tag) => /size="icon(?:-sm)?"/.test(tag.attrs) && !/ariaLabel=/.test(tag.attrs))
      .map((tag) => `${tag.where}:${tag.line}`)
    expect(iconConfirm).toEqual([])
  })

  it("каждая шапка колонки объявлена через scope", () => {
    // Без scope экранный читатель связывает ячейку `<td>` только с позицией в
    // сетке: заголовок «Сумма» не произносится, и таблица счёта превращается в
    // поток чисел. `scope` — единственный способ сказать это разметкой.
    const unscoped = tableHeads
      .filter((tag) => !/\bscope=/.test(tag.attrs))
      .map((tag) => `${tag.where}:${tag.line}`)
    expect(unscoped).toEqual([])
  })
})
