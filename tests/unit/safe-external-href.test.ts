import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { safeExternalHref } from "@/lib/safe-href"

/**
 * Каждый кейс — строка из живого замера ../.evidence/corvid-ui/href-resolve-probe.json
 * (до правки), а не выдуманное ожидание: «grafit.studio» давал
 * http://localhost:3000/grafit.studio, «//evil.example/x» уходил на
 * http://evil.example/x, «data:text/html,<script>…» оставался в href.
 * «javascript:…» вырезает сам React 19 (js-href-probe.json), но узел всё равно
 * оставался кликабельным и бросал ошибку во вкладке.
 */

describe("safeExternalHref (#170)", () => {
  it("штатный ввод без схемы получает https", () => {
    expect(safeExternalHref("grafit.studio")).toBe("https://grafit.studio/")
    expect(safeExternalHref("  grafit.studio  ")).toBe("https://grafit.studio/")
    expect(safeExternalHref("example.com/path")).toBe("https://example.com/path")
    // IDNA-маппинг «пример.рф», отдающий URL-парсер (замер, не наугад):
    expect(safeExternalHref("пример.рф")).toBe("https://xn--e1afmkfd.xn--p1ai/")
  })

  it("protocol-relative закрепляется за https, а не за текущим протоколом", () => {
    expect(safeExternalHref("//evil.example/x")).toBe("https://evil.example/x")
  })

  it("пустой хост в protocol-relative — это текст, а не исключение", () => {
    // Живое наблюдение: поле website принимает «//» как есть (companies.create
    // отдаёт 200 и хранит "//"), а резолвер на этой ветке бросает
    // ERR_INVALID_URL — то есть страница списка падает в error boundary вместо
    // того чтобы показать не-ссылку. Инвариант функции: возвращает строку или
    // null на ЛЮБОМ входе, бросать она не права.
    for (const value of ["//", "///", "// ", "//\t", "http://", "https://"]) {
      expect(() => safeExternalHref(value), JSON.stringify(value)).not.toThrow()
      expect(safeExternalHref(value), JSON.stringify(value)).toBeNull()
    }
  })

  it("разрешённые схемы проходят, нормализуясь URL-парсером", () => {
    expect(safeExternalHref("https://grafit.studio")).toBe("https://grafit.studio/")
    expect(safeExternalHref("http://x.test/a?b=1")).toBe("http://x.test/a?b=1")
    expect(safeExternalHref("HTTPS://A.B")).toBe("https://a.b/")
  })

  it("исполняемые и прочие схемы не становятся ссылкой", () => {
    for (const value of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "java\tscript:alert(1)",
      " data:text/html,<script>alert(1)</script>",
      "mailto:a@b.co",
      "blob:http://localhost:3000/x",
    ]) {
      expect(safeExternalHref(value), value).toBeNull()
    }
  })

  it("текст, не похожий на адрес, остаётся текстом", () => {
    for (const value of ["", "   ", "не сайт", "no dots here", "example", ".leading"]) {
      expect(safeExternalHref(value), JSON.stringify(value)).toBeNull()
    }
    expect(safeExternalHref(null)).toBeNull()
    expect(safeExternalHref(undefined)).toBeNull()
  })

  it("дыра замера закрыта: голое имя не резолвится в маршрут приложения", () => {
    const href = safeExternalHref("grafit.studio")!
    expect(href.startsWith("http://localhost:3000/")).toBe(false)
    expect(new URL(href).hostname).toBe("grafit.studio")
  })
})

/**
 * Гейт по ширине (#170). Первая версия парсила JSX регуляркой и давала 7
 * ложных срабатываний: split по «:» резал `mailto:`/`tel:` и обрывал
 * `/deals/${…}` на первой фигурной скобке. Вместо разбора выражений — два
 * точных свойства, каждое измерено на текущем дереве:
 *   1) ни один href не получает `.website` в обход safeExternalHref;
 *   2) `target="_blank"` во всём src остался ровно в одном месте — в
 *      <WebsiteLink>, и именно там он обязан нести noopener+noreferrer.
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
const texts = new Map(files.map((file) => [rel(file), fs.readFileSync(file, "utf8")]))

/**
 * `href={ … .website … }` в обход резолвера. скобки внутри выражения запрещены
 * (`[^{}]`), поэтому `href={href}` и `/deals/${…}` не попадают, а перенос
 * строки — попадает: `[^{}]` матчит и переводы, иначе многострочный
 * `href={\n company.website\n}` остался бы незамеченным.
 */
function unguardedWebsiteHrefs(sources: Map<string, string> = texts): string[] {
  const bad: string[] = []
  for (const [where, text] of sources) {
    for (const match of text.matchAll(/href=\{[^{}]{0,200}?\.website\b/g)) {
      if (/safeExternalHref\s*\(/.test(match[0])) continue
      bad.push(`${where}:${text.slice(0, match.index).split("\n").length} → ${match[0].replace(/\s+/g, " ")}`)
    }
  }
  return bad
}

function blankTargetFiles(sources: Map<string, string> = texts): string[] {
  return [...sources]
    .filter(([, text]) => text.includes('target="_blank"'))
    .map(([where]) => where)
    .sort()
}

describe("Ни один href не получает пользовательский адрес в обход safeExternalHref (#170)", () => {
  it("сканер видит исходники и оба эталонных маркера", () => {
    // Позитивный контроль: без него «нарушений нет» неотличимо от «регулярка
    // ничего не нашла» — тот же класс дефекта, что в гейте #166.
    expect(files.length).toBeGreaterThan(40)
    expect([...texts.values()].some((text) => text.includes("href={`/deals/${"))).toBe(true)
    expect([...texts.values()].some((text) => text.includes("href={item.href}"))).toBe(true)
  })

  it("сканер ловит исходную поломку в однострочной и многострочной записи", () => {
    // Контроль на синтетике: обе формы — та, что реально сломалась в #170, и её
    // перенесённая на новую строку копия, которую линейный скан бы пропустил.
    const sample = new Map([
      ["synthetic-inline", `<a href={company.website}>x</a>`],
      ["synthetic-multiline", `<a\n  href={\n    contact.website\n  }\n>x</a>`],
      ["synthetic-resolved", `<a href={safeExternalHref(company.website)}>ok</a>`],
      ["synthetic-internal", `<a href={\`/deals/\${deal.id}\`}>ok</a>`],
      ["synthetic-blank", `<a href={href} target="_blank">ok</a>`],
    ])
    expect(unguardedWebsiteHrefs(sample)).toEqual([
      "synthetic-inline:1 → href={company.website",
      "synthetic-multiline:2 → href={ contact.website",
    ])
    expect(blankTargetFiles(sample)).toEqual(["synthetic-blank"])
  })

  it("website-поля не попадают в href напрямую", () => {
    expect(unguardedWebsiteHrefs()).toEqual([])
  })

  it("единственный target=_blank — это WebsiteLink с noopener+noreferrer", () => {
    expect(blankTargetFiles()).toEqual(["components/website-link.tsx"])
    const component = texts.get("components/website-link.tsx")!
    expect(component).toContain('rel="noopener noreferrer"')
  })

  it("ссылка отличается от не-ссылки не только цветом", () => {
    // Замер link-affordance-probe.json: у <a> lab(14.08), у <span> lab(41.93),
    // text-decoration: none у обоих. Разница только в цвете — WCAG 1.4.1.
    // Поэтому подчёркивание в покое обязано остаться в компоненте.
    const component = texts.get("components/website-link.tsx")!
    expect(component).toContain("underline decoration-primary/40 underline-offset-2")
    // «hover:underline» как единственный сигнал — тот же дефект в другой форме.
    expect(component).not.toMatch(/className[^)]*hover:underline/)
  })

  it("обе ветки — блочный бокс: inline + truncate распирает карточку на 360px", () => {
    // Регресс, который поймал гейт crm.spec.ts:10 уже после починки #170: у
    // inline-элемента `overflow:hidden` и `text-overflow:ellipsis` не действуют
    // вовсе, а `white-space:nowrap` из `truncate` запрещает перенос. Замер
    // overflow-360-before.json: <a> rect 353px при 302px доступных,
    // scrollWidth документа 394px на viewport 360px. Блочный бокс нужен, чтобы
    // переданный вызывающим `truncate` делал то, что обещает
    // (overflow-360-after.json: scrollWidth 360px, rect 278px, clipped=true).
    const component = texts.get("components/website-link.tsx")!
    const boxes = [...component.matchAll(/<(a|span)\b[\s\S]*?className=\{cn\(\s*"([a-z-]+)/g)]
    expect(boxes).toHaveLength(2)
    for (const [, tag, display] of boxes) {
      expect(display, `<${tag}> обязан быть block`).toBe("block")
    }
  })

  it("WebsiteLink подключён там, где живут website-поля", () => {
    for (const where of [
      "app/(dashboard)/companies/page.tsx",
      "app/(dashboard)/companies/[id]/company-detail.tsx",
    ]) {
      const text = texts.get(where)!
      expect(text, where).toContain('import { WebsiteLink } from "@/components/website-link"')
      expect(text, where).toContain("<WebsiteLink")
    }
  })
})
