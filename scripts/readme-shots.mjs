// Съёмка трёх галерейных кадров README (docs/screenshots/*.jpg) с ЖИВОГО лендинга.
// Запуск при поднятой npm run start на :3000: node scripts/readme-shots.mjs
// Лендинг не требует логина, поэтому снимки нельзя подделать мокапом: это тот же
// HTML, что отдаёт продакшн-сборка. Размеры кадров зафиксированы и проверяются
// гейтом tests/unit/marketing-assets.test.ts.
import { chromium } from "@playwright/test"
import { readFileSync } from "node:fs"

const base = "http://localhost:3000"
const outDir = "docs/screenshots"

const SHOTS = [
  { name: "home", width: 1440, height: 900, scale: 1, scroll: null },
  // Рамка счёта целиком: кадрируем по верхнему краю картинки, а не по началу секции,
  // иначе верхний кадр обрезает заголовок счёта ровно пополам.
  { name: "content", width: 1440, height: 900, scale: 1, scroll: '[alt^="Скриншот счёта"]', offset: 70 },
  { name: "mobile", width: 390, height: 844, scale: 2, scroll: null },
]

const browser = await chromium.launch()
for (const shot of SHOTS) {
  const ctx = await browser.newContext({
    viewport: { width: shot.width, height: shot.height },
    deviceScaleFactor: shot.scale,
  })
  const page = await ctx.newPage()
  await page.goto(`${base}/`, { waitUntil: "networkidle" })
  await assertServedBytesAreFresh(page)
  if (shot.scroll) {
    const el = page.locator(shot.scroll)
    await el.evaluate((node, offset) => {
      window.scrollTo({ top: node.getBoundingClientRect().top + window.scrollY - offset, behavior: "instant" })
    }, shot.offset)
    await el.evaluate((node) => node.decode())
    await page.waitForTimeout(700)
  }
  const out = `${outDir}/${shot.name}.jpg`
  await page.screenshot({ path: out, type: "jpeg", quality: 82 })
  await ctx.close()
  const { w, h } = jpegDims(out)
  const want = { w: shot.width * shot.scale, h: shot.height * shot.scale }
  if (w !== want.w || h !== want.h) {
    console.error(`${shot.name}.jpg: получилось ${w}x${h}, ожидалось ${want.w}x${want.h}`)
    process.exit(1)
  }
  console.log(`${shot.name}.jpg ${w}x${h} ${Math.round(readFileSync(out).length / 1024)}KB`)
}
await browser.close()

// Оптимизатор картинок Next отдаёт перекодированные байты из .next/cache/images и
// ключ кэша не содержит mtime файла: переснял public/screenshots/*.png, а прод
// всё ещё показывает старый кадр. Снимок README с таким кадром враньё, поэтому
// сравниваем coarse-сигнатуру того, что отдаёт /_next/image, с тем, что лежит на
// диске, до съёмки.
async function assertServedBytesAreFresh(page) {
  const stale = await page.evaluate(async () => {
    const sig = async (href) => {
      const res = await fetch(href)
      const bmp = await createImageBitmap(await res.blob())
      const c = document.createElement("canvas")
      c.width = 16
      c.height = 10
      const g = c.getContext("2d")
      g.drawImage(bmp, 0, 0, 16, 10)
      const d = g.getImageData(0, 0, 16, 10).data
      return Array.from({ length: d.length / 4 }, (_, i) => (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3)
    }
    const out = []
    for (const img of document.querySelectorAll('img[src^="/_next/image"]')) {
      const u = new URL(img.src, location.href)
      const raw = u.searchParams.get("url")
      if (!raw?.startsWith("/screenshots/")) continue
      const a = await sig(u.pathname + u.search)
      const s = await sig(raw)
      const cell = a.map((v, i) => Math.abs(v - s[i]))
      const mean = cell.reduce((x, y) => x + y, 0) / cell.length
      const max = Math.max(...cell)
      // Пороги мерялись на живом сервере: свежий кадр даёт mean <= 0.2 и max <= 6
      // (шум перекодирования в AVIF), подменный - mean 10.5 и max 221.
      if (mean > 2 || max > 20) {
        out.push(`${raw}: сервер отдаёт кадр, отличающийся от файла на диске (mean ${mean.toFixed(1)}, max ${max.toFixed(0)})`)
      }
    }
    return out
  })
  if (stale.length) {
    console.error(
      "Устаревший кэш оптимизатора — удалите .next/cache/images, перезапустите npm run start:\n" +
        stale.join("\n")
    )
    process.exit(1)
  }
}

function jpegDims(file) {  const b = readFileSync(file)
  let i = 2
  while (i < b.length) {
    if (b[i] !== 0xff) {
      i += 1
      continue
    }
    const marker = b[i + 1]
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) }
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2
      continue
    }
    i += 2 + b.readUInt16BE(i + 2)
  }
  throw new Error(`${file}: не нашли SOF — это не JPEG`)
}
