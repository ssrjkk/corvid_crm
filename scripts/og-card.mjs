// Съёмка OG-визитки для GitHub Pages: docs/og-card.png (1200×630).
//
// Почему скриншот, а не ручная графика: на прежней карточке были числа
// покрытия («200 автотестов и 23 e2e») и интерфейс до V35. Числа устарели —
// ровно тот же класс лжи, что счётчики в README, которые сверяет
// tests/unit/docs-counters.test.ts, а картинка спорила с самим приложением.
// Здесь карточка — верхняя часть реальной страницы визитки, чьи цифры и
// скриншоты держатся гейтами, поэтому устареть отдельно она не может.
//
// Но картинка всё равно отстаёт от текста, если её не переснять: в кадре лежит
// абзац с числом автотестов. Поэтому рядом пишется docs/og-card.source.json с
// sha256 страницы на момент съёмки, и tests/unit/marketing-assets.test.ts
// красным требует пересъёмку после любой правки лендинга.
//
// Запуск: node scripts/og-card.mjs      # сервер не нужен, файл читается напрямую
import { chromium } from "@playwright/test"
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"

const out = path.join(process.cwd(), "docs", "og-card.png")
const src = path.join(process.cwd(), "docs", "index.html")
const sidecar = path.join(process.cwd(), "docs", "og-card.source.json")

function pngDims(file) {
  const b = readFileSync(file)
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }
}

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } })
await page.goto(`file:///${src.replace(/\\/g, "/")}`, { waitUntil: "load" })
// Локальные woff2 лежат рядом: без этого карточка рендерится резервным
// шрифтом, и вёрстка героя разъедется.
await page.evaluate(() => document.fonts.ready)
await page.waitForTimeout(400)
const buf = await page.screenshot({ clip: { x: 0, y: 0, width: 1200, height: 630 } })
await browser.close()
writeFileSync(out, buf)

const { w, h } = pngDims(out)
console.log(`docs/og-card.png ${w}x${h} ${Math.round(buf.length / 1024)}KB`)
if (w !== 1200 || h !== 630) {
  console.error("размер не совпадает с og:image:width/height в docs/index.html")
  process.exit(1)
}

// Печатается после проверки размера: манифест не должен заявлять кадр, который
// сам скрипт отверг.
const sourceHash = createHash("sha256").update(readFileSync(src)).digest("hex")
writeFileSync(
  sidecar,
  JSON.stringify({ source: "docs/index.html", sha256: sourceHash }, null, 2) + "\n",
)
console.log(`docs/og-card.source.json sha256=${sourceHash.slice(0, 12)}…`)
