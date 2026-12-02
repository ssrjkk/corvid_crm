import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { renderToStaticMarkup } from "react-dom/server"
import { RecordCardTitle } from "@/components/record-card-title"

/**
 * Гейт #180 (переполнение карточки) и #169 (типографика заголовка записи).
 *
 * Замер 01.12.2026 (`.evidence/corvid-ui/180-before.log`) на собранном артефакте:
 * на /deals карточка 315px при содержимом 730px, правый край текста 1011px при
 * крае карточки 595px; на /projects — 758px и 1039px. Заголовок ложился поверх
 * соседней карточки. На /companies и /contacts той же сборке переполнения не
 * было (313px при 315px) — разница объясняется одним классом:
 * `overflow-wrap: break-word` НЕ участвует в расчёте min-content, а
 * `[overflow-wrap:anywhere]` участвует, и grid-трек `1fr` = `minmax(auto, 1fr)`
 * перестаёт растягиваться под неделимым словом.
 *
 * Поэтому гейт механический, а не визуальный: «anywhere, а не break-word» и
 * «минимальная ширина ограничена» — свойства, которые сканер видит в исходнике
 * так же однозначно, как браузер в макете. Живая геометрия меряется в e2e
 * (`e2e/crm.spec.ts`, «card fits its column»), тут — контракт и его внедрение.
 *
 * Позитивные контролы обязательны: пустая выборка нарушений неотличима от
 * сломавшегося сканера (тот же класс дефекта, что в #165 и контраст-прогоне).
 */

const SRC = path.join(process.cwd(), "src")
const DASH = path.join(SRC, "app/(dashboard)")

const LIST_PAGES = [
  "deals/page.tsx",
  "companies/page.tsx",
  "contacts/page.tsx",
  "projects/page.tsx",
  "tasks/page.tsx",
  "activities/page.tsx",
] as const

function tsxFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...tsxFiles(full))
    else if (entry.name.endsWith(".tsx")) out.push(full)
  }
  return out
}

const dashFiles = tsxFiles(DASH)
const rel = (file: string) => path.relative(DASH, file).replace(/\\/g, "/")

/** Заголовок записи рендерится одним узлом: проверим, каким именно. */
function titleHtml(props: Parameters<typeof RecordCardTitle>[0]) {
  return renderToStaticMarkup(<RecordCardTitle {...props} />)
}

describe("RecordCardTitle: контракт заголовка записи (#180/#169)", () => {
  it("ссылка: anywhere + clamp + min-w-0, без break-words и без брендового шрифта", () => {
    const html = titleHtml({ text: "АбсолютноНеделимоеНазваниеСделки", href: "/deals/1" })
    expect(html).toContain("[overflow-wrap:anywhere]")
    expect(html).toContain("line-clamp-2")
    expect(html).toContain("min-w-0")
    expect(html).toContain('href="/deals/1"')
    expect(html).toContain('title="АбсолютноНеделимоеНазваниеСделки"')
    // break-word не участвует в min-content — именно он дал переполнение.
    expect(html).not.toContain("break-words")
    expect(html).not.toContain("break-all")
    // Контракт V35: брендовый Unbounded — за разделами, данные идут Plex Sans.
    expect(html).not.toContain("font-heading")
    expect(html).toContain("font-sans")
  })

  it("без href — span, а не ссылка-заглушка; с иконкой — flex с items-start", () => {
    const span = titleHtml({ text: "Задача" })
    expect(span).toContain("<span")
    expect(span).not.toContain("<a ")
    const withIcon = titleHtml({ text: "Проект", href: "/projects/1", icon: <svg /> })
    expect(withIcon).toContain("flex items-start gap-2")
    expect(withIcon).toMatch(/<svg[\s\S]*?<a /)
  })

  it("twMerge глушит font-heading/leading-none из CardTitle, а не оставляет оба", () => {
    const html = titleHtml({ text: "Компания", href: "/companies/1" })
    const titleClass = /data-slot="card-title" class="([^"]*)"/.exec(html)?.[1] ?? ""
    expect(titleClass).toContain("font-sans")
    expect(titleClass).not.toContain("font-heading")
    expect(titleClass).toContain("leading-snug")
    expect(titleClass).not.toContain("leading-none")
  })
})

/**
 * Зажатый бокс не несёт собственного вертикального отступа: `line-clamp` режет
 * геометрию по padding-edge, поэтому `py` у самого `-webkit-line-clamp`-элемента
 * открывает следующую строку ВНУТРИ его же высоты (замер 01.12.2026,
 * `.evidence/corvid-ui/168-clamp-probe.log`: clamp=2, h=68 при padTop=padBottom=
 * 12px — третья строка заголовка дорисовывалась поверх бейджа «Открыта»).
 * Тап-отступ живёт на обёртке, и именно это различает два написания.
 */
function clampPadViolations(classString: string): boolean {
  // Вариантные префиксы (`max-md:`) игнорируются: отступ под вариантом на зажатом
  // элементе течёт так же, а зажатие под вариантом — экзотика. Токены, адресованные
  // потомку (`*:…`, `[&…`), — отдельная группа: у селект-триггера py-2 лежит на
  // самом триггере, а line-clamp-1 — на значении-потомке, это законно; течёт
  // только отступ и зажатие на ОДНОМ узле.
  const own: string[] = []
  const byChain = new Map<string, string[]>()
  for (const token of classString.split(/\s+/)) {
    const i = token.lastIndexOf(":")
    const base = i === -1 ? token : token.slice(i + 1)
    const chain = i === -1 ? "" : token.slice(0, i)
    if (chain.startsWith("*:") || chain.includes("[&")) {
      const list = byChain.get(chain) ?? []
      list.push(base)
      byChain.set(chain, list)
    } else {
      own.push(base)
    }
  }
  const clamp = /^line-clamp-/
  const pad = /^(p|py|pt|pb)-/
  const ownLeak = own.some((b) => clamp.test(b)) && own.some((b) => pad.test(b))
  const childLeak = [...byChain.values()].some(
    (bases) => bases.some((b) => clamp.test(b)) && bases.some((b) => pad.test(b)),
  )
  return ownLeak || childLeak
}

/** Классы всех узлов разметки, где есть `line-clamp`. */
function clampedClasses(html: string): string[] {
  return [...html.matchAll(/class="([^"]*)"/g)]
    .map((m) => m[1])
    .filter((cls) => cls.includes("line-clamp"))
}

describe("RecordCardTitle: отступ не на зажатом боксе (#168)", () => {
  it("ни один зажатый узел в рендере не несёт своего вертикального отступа", () => {
    const link = clampedClasses(titleHtml({ text: "Сделка", href: "/deals/1" }))
    const span = clampedClasses(titleHtml({ text: "Задача" }))
    expect(link.length + span.length).toBeGreaterThanOrEqual(2)
    expect([...link, ...span].filter(clampPadViolations)).toEqual([])
    // Обёртка-ссылка отступ имеет — иначе тап-таргет на тач-ширине снова 22px.
    expect(titleHtml({ text: "Сделка", href: "/deals/1" })).toContain("max-md:py-3")
  })

  it("грамматика ловит эталонное нарушение и не косит верную обёртку", () => {
    // Ровно мутация M13: `max-md:py-3` переехал на зажатый бокс.
    expect(clampPadViolations("line-clamp-2 min-w-0 font-semibold max-md:py-3")).toBe(true)
    expect(clampPadViolations("line-clamp-2 p-3")).toBe(true)
    // Верная форма: отступ на обёртке, зажатый бокс без него.
    expect(clampPadViolations("block min-w-0 max-md:py-3")).toBe(false)
    expect(clampPadViolations("line-clamp-2 min-w-0 px-2")).toBe(false)
    // Штатный SelectTrigger: py-2 на триггере, clamp на потомке — не течёт.
    expect(
      clampPadViolations("px-2.5 py-2 *:data-[slot=select-value]:line-clamp-1"),
    ).toBe(false)
    // …но отступ на самом зажатом потомке — течёт.
    expect(
      clampPadViolations("px-2.5 *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:py-3"),
    ).toBe(true)
  })

  it("ни один literal-класс в src не ставит отступ на зажатый бокс", () => {
    // Скан по литералам: Tailwind всё равно не собирает класс из переменных, а
    // `line-clamp` обязан лежать в одном литерале. Компонент, где классы
    // склеивает `cn`, закрыт проверкой выше — на отрендеренной разметке.
    const offenders: string[] = []
    for (const file of tsxFiles(SRC)) {
      const text = fs.readFileSync(file, "utf8")
      for (const lit of text.match(/"[^"\n]*"/g) ?? []) {
        if (clampPadViolations(lit)) {
          offenders.push(`${path.relative(SRC, file).replace(/\\/g, "/")}: ${lit.slice(0, 72)}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})

/**
 * Блоки `<CardTitle>…</CardTitle>` в исходнике. Вложенных CardTitle нет, поэтому
 * жадный «до первого </CardTitle>» корректен, а `(?:(?!<\/CardTitle>)[\s\S])*?`
 * не даёт блоку перепрыгнуть на следующий заголовок.
 */
function cardTitleBlocks(text: string): { block: string; line: number }[] {
  const re = /<CardTitle\b[\s\S]*?>(?:(?!<\/CardTitle>)[\s\S])*?<\/CardTitle>/g
  return [...text.matchAll(re)].map((m) => ({
    block: m[0],
    line: text.slice(0, m.index).split("\n").length,
  }))
}

/**
 * Ручной заголовок, обходящий контракт: break-words/break-all вместо anywhere
 * (не участвует в min-content) либо <Link> внутри CardTitle без clamp и min-w-0.
 */
function titleViolations(text: string): string[] {
  return cardTitleBlocks(text)
    .filter(({ block }) => /break-words|break-all/.test(block) || /<Link\b/.test(block))
    .map(({ line }) => String(line))
}

describe("Внедрение контракта на списковых страницах (#180)", () => {
  it("сканер видит исходники и все шесть списков", () => {
    expect(dashFiles.length).toBeGreaterThan(15)
    for (const page of LIST_PAGES) {
      expect(fs.existsSync(path.join(DASH, page)), page).toBe(true)
    }
  })

  it("грамматика сканера ловит эталонное нарушение (позитивный контроль)", () => {
    // Ровно та разметка, с которой начинался #180 на /deals. Без этого контроля
    // пустый список ниже неотличим от сломавшегося регулярного выражения.
    const before = `
      <CardTitle className="min-w-0 text-lg">
        <Link href={\`/deals/\${deal.id}\`} className="min-w-0 break-words hover:underline">
          {deal.title}
        </Link>
      </CardTitle>`
    expect(cardTitleBlocks(before)).toHaveLength(1)
    expect(titleViolations(before)).toEqual(["2"])
    // …а блок «Воронка продаж» без записи — чистый, гейт не косит всё подряд.
    expect(titleViolations(`<CardHeader><CardTitle>Воронка продаж</CardTitle></CardHeader>`)).toEqual([])
  })

  it("ни один CardTitle в дашборде не обходит контракт", () => {
    const violations = dashFiles.flatMap((file) =>
      titleViolations(fs.readFileSync(file, "utf8")).map((line) => `${rel(file)}:${line}`),
    )
    expect(violations).toEqual([])
  })

  it("каждый список использует RecordCardTitle, а не свою разметку заголовка", () => {
    const missing = LIST_PAGES.filter((page) => {
      const text = fs.readFileSync(path.join(DASH, page), "utf8")
      return !text.includes("<RecordCardTitle") || !text.includes("record-card-title")
    })
    expect(missing).toEqual([])
    const uses = LIST_PAGES.reduce(
      (n, page) =>
        n + (fs.readFileSync(path.join(DASH, page), "utf8").match(/<RecordCardTitle/g) ?? []).length,
      0,
    )
    expect(uses).toBeGreaterThanOrEqual(LIST_PAGES.length)
  })
})

