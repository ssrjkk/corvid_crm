import { describe, expect, it } from "vitest"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"

/**
 * Гейт маркетинговых поверхностей: картинка и подпись к ней не имеют права врать.
 *
 * Что ломалось (замерено в этой волне):
 * - `docs/screenshots/home.jpg` и `content.jpg` снимались вручную 24.11 и до
 *   пересъёмки показывали «200 автотестов и 22 e2e» прямо на обложке README,
 *   тогда как текст под ней утверждал 590 и 85;
 * - подпись к счёту INV-0001 звала клиента «ООО Аврора» на 45 000 ₽ со статусом
 *   «Оплачен», а `scripts/seed-demo.mjs` с тех пор выдаёт Кофейню «Ромашка»,
 *   60 000 ₽ и «Черновик»;
 * - `src/app/page.tsx` и `docs/index.html` объявляли высоту конвейерного кадра
 *   1928 px при настоящем PNG 1800 px;
 * - переснятый `public/screenshots/pipeline.png` продакшн-сервер отдавал из
 *   кэша оптимизатора старыми байтами, поэтому свежий снимок мог выйти старым;
 * - `docs/og-card.png`, переснятая под V35, пережила правку счётчика в тексте
 *   лендинга: в кадре осталось «596 автотестов», когда страница звала 607. PNG
 *   при этом не менялся ни в одном диффе, поэтому статикой такой разрыв не
 *   ловится — съёмка теперь оставляет sha256 страницы рядом.
 *
 * Класс лжи тот же, что у счётчиков в README: число на витрине не сверено с
 * источником. Последствия кэша оптимизатора статикой не проверяется — его
 * закрывает `scripts/readme-shots.mjs`, который сравнивает отдаваемые байты с
 * файлом на диске до съёмки.
 */

const ROOT = process.cwd()
const MARKETING = ["src/app/page.tsx", "docs/index.html", "README.md", "README.ru.md"]

function read(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), "utf8")
}

function abs(rel: string): string {
  return path.join(ROOT, rel)
}

/** Ширина и высота лежат в IHDR: байты 16..24, big-endian. */
function pngDims(file: string): { w: number; h: number } | null {
  const b = fs.readFileSync(abs(file))
  if (b.subarray(1, 8).toString("latin1") !== "PNG\r\n\x1a\n") return null
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }
}

/** Ссылка на картинку -> путь в репозитории. `docs/` публикуется как корень GitHub Pages. */
function resolveRef(ref: string, from: string): string {
  const clean = ref.replace(/^https?:\/\/[^/]+\/corvid_crm\//, "").replace(/^\/+/, "")
  if (ref.startsWith("/")) return path.posix.join("public", clean)
  if (ref.startsWith("http")) return path.posix.join("docs", clean)
  const dir = path.posix.dirname(from)
  return path.posix.normalize(path.posix.join(dir, ref))
}

function imageRefs(text: string): string[] {
  return [...text.matchAll(/["(]([^"'()\s]+\.(?:png|jpe?g))["')]/g)].map((m) => m[1])
}

/** Пары `src` + заявленных размеров: в JSX они идут отдельными атрибутами. */
function declaredDims(source: string): { file: string; w: number; h: number }[] {
  const out: { file: string; w: number; h: number }[] = []
  const jsx = /src="(\/screenshots\/[\w.-]+)"[\s\S]{0,400}?width=\{(\d+)\}[\s\S]{0,40}?height=\{(\d+)\}/g
  for (const m of source.matchAll(jsx)) out.push({ file: `public${m[1]}`, w: +m[2], h: +m[3] })
  const html = /<img src="(screenshots\/[\w.-]+)" width="(\d+)" height="(\d+)"/g
  for (const m of source.matchAll(html)) out.push({ file: path.posix.join("docs", m[1]), w: +m[2], h: +m[3] })
  return out
}

function metaSize(html: string, name: string): number | null {
  const m = html.match(new RegExp(`<meta property="og:image:${name}" content="(\\d+)">`))
  return m ? Number(m[1]) : null
}

/**
 * Карточка — пиксели лендинга, поэтому правка текста лендинга делает картинку
 * устаревшей без единого диффа в PNG. Съёмка пишет рядом sha256 страницы;
 * несовпадение = «переснимите», а не «размер не тот».
 */
function ogCardState(sidecarJson: string | null, current: string): { ok: boolean; why: string } {
  if (sidecarJson === null) {
    return { ok: false, why: "нет docs/og-card.source.json — переснимите карточку (node scripts/og-card.mjs)" }
  }
  const meta = JSON.parse(sidecarJson) as { source?: unknown; sha256?: unknown }
  if (meta.source !== "docs/index.html") {
    return { ok: false, why: `манифест заявляет источник ${String(meta.source)}, а не docs/index.html` }
  }
  if (typeof meta.sha256 !== "string") return { ok: false, why: "в манифесте нет строки sha256" }
  return meta.sha256 === current
    ? { ok: true, why: "карточка снята с текущего лендинга" }
    : { ok: false, why: "лендинг правился после съёмки — переснимите docs/og-card.png" }
}

/** Итог демо-счёта считается из тех же literals, что пишет `scripts/seed-demo.mjs`. */
function seededInvoice(): { total: number; company: string } {
  const seed = read("scripts/seed-demo.mjs")
  const items = [...seed.matchAll(/\{\s*name: "[^"]+",\s*qty: (\d+),\s*price: (\d+)\s*\}/g)]
  expect(items.length, "в seed-demo.mjs не нашли позиции демо-счёта").toBeGreaterThanOrEqual(2)
  const total = Math.round(items.reduce((s, m) => s + Math.round(+m[1] * +m[2] * 100) / 100, 0) * 100) / 100
  const companyLine = seed
    .slice(seed.indexOf("INSERT INTO Company"))
    .split("\n")
    .find((line) => /^\s*"[^"]+",\s*$/.test(line))
  const company = companyLine?.trim().replace(/,$/, "").replace(/^"|"$/g, "")
  expect(company, "в seed-demo.mjs не нашли имя демо-компании").toBeTruthy()
  return { total, company: company as string }
}

/** `60000` -> `60 000` — ровно так сумму печатает интерфейс и так она должна стоять в подписи. */
function group(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ")
}

function invoiceCaptions(source: string): string[] {
  return source.split("\n").filter((line) => line.includes("INV-0001") && line.includes("₽"))
}

describe("маркетинговые картинки и подписи соответствуют источнику", () => {
  it("каждая ссылка на снимок с обложки и лендинга ведёт на файл в git", () => {
    const refs = MARKETING.flatMap((file) => imageRefs(read(file)).map((r) => ({ file, r })))
    expect(refs.length, "детектор не нашёл ни одной картинки в маркетинге").toBeGreaterThanOrEqual(6)
    const tracked = new Set(
      execGit(["ls-files", "-z", "--", "public/screenshots", "docs/screenshots", "docs"])
        .split("\0")
        .filter(Boolean)
    )
    const bad = refs
      .map(({ file, r }) => {
        const target = resolveRef(r, file)
        if (!fs.existsSync(abs(target))) return `${file}: ${r} -> ${target} — файла нет на диске`
        if (!tracked.has(target.split(path.sep).join("/"))) return `${file}: ${r} -> ${target} — не в git`
        return null
      })
      .filter((m): m is string => m !== null)
    expect(bad, "обложка или лендинг ссылаются на отсутствующий ассет").toEqual([])
  })

  it("копии скриншотов в docs побайтово равны тем, что отдаёт приложение", () => {
    const pub = fs.readdirSync(abs("public/screenshots")).filter((f) => f.endsWith(".png"))
    const docs = fs.readdirSync(abs("docs/screenshots")).filter((f) => f.endsWith(".png"))
    expect(new Set(docs), "наборы PNG в docs и public разошлись").toEqual(new Set(pub))
    const drifted = pub.filter((f) => !fs.readFileSync(abs(`public/screenshots/${f}`)).equals(fs.readFileSync(abs(`docs/screenshots/${f}`))))
    expect(drifted, "docs/screenshots отстаёт от public/screenshots — перескопируйте после съёмки").toEqual([])
  })

  it("заявленные width/height совпадают с настоящими размерами PNG", () => {
    const declared = MARKETING.flatMap((file) => declaredDims(read(file)))
    expect(declared.length, "детектор не нашёл заявленных размеров картинок").toBeGreaterThanOrEqual(6)
    const bad = declared
      .map((d) => {
        const real = pngDims(d.file)
        if (!real) return `${d.file} — это не PNG`
        return real.w === d.w && real.h === d.h ? null : `${d.file}: заявлено ${d.w}x${d.h}, на диске ${real.w}x${real.h}`
      })
      .filter((m): m is string => m !== null)
    expect(bad, "лендинг и docs объявляют размеры, которых нет у файла").toEqual([])
  })

  it("og-card ровно того размера, который заявлен в og:image", () => {
    const html = read("docs/index.html")
    const real = pngDims("docs/og-card.png")
    expect(real, "docs/og-card.png — не PNG").not.toBeNull()
    const w = metaSize(html, "width")
    const h = metaSize(html, "height")
    expect([w, h], "в docs/index.html нет og:image:width/height").toEqual([real!.w, real!.h])
  })

  it("og-card снята с текущей версии лендинга", () => {
    const current = createHash("sha256").update(read("docs/index.html")).digest("hex")
    const file = abs("docs/og-card.source.json")
    const state = ogCardState(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null, current)
    expect(state.ok, state.why).toBe(true)
  })

  it("подпись к счёту пересказывает демо-сид, а не прошлую съёмку", () => {
    const { total, company } = seededInvoice()
    const lines = MARKETING.flatMap((file) => invoiceCaptions(read(file)).map((l) => `${file}: ${l.trim()}`))
    expect(lines.length, "в маркетинге нет ни одной подписи к счёту").toBeGreaterThanOrEqual(2)
    const bad = lines.filter((l) => !l.includes(group(total)) || !l.includes(company))
    expect(bad, `подписи к INV-0001 расходятся с сидом (итог ${group(total)} ₽, клиент ${company})`).toEqual([])
  })

  it("детекторы ловят подделанные нарушения (самопроверка)", () => {
    const planted = `
      <Image src="/screenshots/pipeline.png" width={2880} height={1928} />
      <img src="screenshots/invoice.png" width="2880" height="1800">
    `
    const dims = declaredDims(planted)
    expect(dims.length, "детектор размеров не читает подсадку").toBe(2)
    expect(dims.some((d) => d.h === 1928), "подсаженный 1928 не прошёл в детектор").toBe(true)

    const staleCaption = `alt="Скриншот счёта INV-0001: ООО Аврора, итого 45 000 ₽"`
    expect(invoiceCaptions(staleCaption).length, "подсадку не заметили как подпись счёта").toBe(1)
    const { total, company } = seededInvoice()
    expect(staleCaption.includes(group(total)), "свежая подпись прошла бы как устаревшая").toBe(false)
    expect(staleCaption.includes(company), "в подсадке нет имени из сида — детектор имени молчит").toBe(false)

    const fresh = `счёт INV-0001 · ${company} · ${group(total)} ₽`
    expect(invoiceCaptions(fresh).length).toBe(1)
    expect(fresh.includes(group(total)) && fresh.includes(company), "исправленная форма не проходит предикат").toBe(true)

    expect(resolveRef("/screenshots/pipeline.png", "src/app/page.tsx")).toBe("public/screenshots/pipeline.png")
    expect(imageRefs('![x](docs/screenshots/home-нет.jpg)').length, "детектор ссылок теряет не-ASCII имя").toBe(1)
    expect(resolveRef("docs/screenshots/home.jpg", "README.ru.md")).toBe("docs/screenshots/home.jpg")
    expect(resolveRef("screenshots/pipeline.png", "docs/index.html")).toBe("docs/screenshots/pipeline.png")
    expect(resolveRef("https://ssrjkk.github.io/corvid_crm/og-card.png", "docs/index.html")).toBe("docs/og-card.png")

    const current = createHash("sha256").update(read("docs/index.html")).digest("hex")
    expect(ogCardState(null, current).ok, "детектор не замечает отсутствующий манифест съёмки").toBe(false)
    const stale = JSON.stringify({ source: "docs/index.html", sha256: "0".repeat(64) })
    expect(ogCardState(stale, current).ok, "детектор пропускает устаревший хеш лендинга").toBe(false)
    const fixed = JSON.stringify({ source: "docs/index.html", sha256: current })
    expect(ogCardState(fixed, current).ok, "исправленный манифест не проходит предикат").toBe(true)
  })
})

function execGit(args: string[]): string {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" })
}
