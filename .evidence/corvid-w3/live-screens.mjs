/**
 * Живой прогон экранов волны 3: пять деталей, календарь, скелет и граница ошибки —
 * в обеих темах, с замером контраста по computed-style (цвет резолвится через canvas,
 * иначе Chrome отдаёт oklab() и арифметика врёт) и скриншотами для личного просмотра.
 *
 * Граница вызывается по-настоящему: ответ `invoices.getById` портится до `{}`,
 * клиент падает на `invoice.items.map` во время рендера, и `(dashboard)/error.tsx`
 * обязана показать название раздела, а после «Попробовать снова» — живые данные.
 */
import { chromium } from "@playwright/test"
import fs from "node:fs"
import path from "node:path"

// localhost, а не 127.0.0.1: cookie из e2e/.auth.json заведен на хост localhost.
const BASE = process.env.LIVE_BASE ?? "http://localhost:3000"
const OUT = path.join(".evidence", "corvid-w3", "screens" + (process.env.LIVE_TAG ?? ""))
fs.mkdirSync(OUT, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Замер контраста видимого текста в живом рендере. Замкнут: никаких внешних переменных. */
const CONTRAST = () => {
  const cv = document.createElement("canvas")
  cv.width = 1
  cv.height = 1
  const ctx = cv.getContext("2d", { willReadFrequently: true })
  const parse = (c) => {
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = "#000"
    ctx.fillStyle = c
    ctx.fillRect(0, 0, 1, 1)
    const d = ctx.getImageData(0, 0, 1, 1).data
    return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 }
  }
  const over = (fg, bg) => ({
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  })
  const lum = (c) => {
    const f = (v) => {
      v /= 255
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
    }
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b)
  }
  const ratio = (a, b) => {
    const l1 = lum(a)
    const l2 = lum(b)
    const hi = Math.max(l1, l2)
    const lo = Math.min(l1, l2)
    return (hi + 0.05) / (lo + 0.05)
  }
  const WHITE = { r: 255, g: 255, b: 255, a: 1 }
  const fails = []
  const seen = new Set()
  let measured = 0
  let min = Infinity
  let minPair = null

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  let node
  while ((node = walker.nextNode())) {
    const text = (node.nodeValue || "").trim()
    if (!text) continue
    const el = node.parentElement
    if (!el || el.closest("script,style,noscript,template,[inert]")) continue
    if (el.closest('[aria-hidden="true"]')) continue
    const cs = getComputedStyle(el)
    if (cs.visibility === "hidden" || cs.display === "none" || parseFloat(cs.opacity) < 0.15) continue
    const rect = el.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) continue

    // Слои фона от элемента вверх, пока не упрёмся в непрозрачный.
    const layers = []
    let cur = el
    let opaque = null
    while (cur && cur.nodeType === 1) {
      const c = parse(getComputedStyle(cur).backgroundColor)
      if (c.a > 0) {
        layers.push(c)
        if (c.a >= 0.999) {
          opaque = c
          break
        }
      }
      cur = cur.parentElement
    }
    let bg = opaque ? { ...opaque } : WHITE
    if (!opaque) {
      const body = parse(getComputedStyle(document.body).backgroundColor)
      if (body.a > 0) bg = { ...body }
    }
    for (let i = layers.length - 1; i >= 0; i--) bg = over(layers[i], bg)

    const fgRaw = parse(cs.color)
    const fg = fgRaw.a >= 0.999 ? fgRaw : over(fgRaw, bg)

    const size = parseFloat(cs.fontSize)
    const weight = parseInt(cs.fontWeight, 10) || 400
    const large = size >= 24 || (size >= 18.66 && weight >= 700)
    const need = large ? 3 : 4.5
    const got = ratio(fg, bg)
    measured += 1
    if (got < min) {
      min = got
      minPair = { text: text.slice(0, 40), size, ratio: +got.toFixed(2) }
    }
    if (got < need) {
      const key = `${Math.round(got * 100)}|${cs.color}|${size}|${text.slice(0, 24)}`
      if (seen.has(key)) continue
      seen.add(key)
      fails.push({
        text: text.slice(0, 48),
        size,
        weight,
        large,
        need,
        ratio: +got.toFixed(2),
        color: cs.color,
        colorRgb: `${Math.round(fg.r)},${Math.round(fg.g)},${Math.round(fg.b)}`,
        bgRgb: `${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)}`,
        path: (() => {
          const parts = []
          let p = el
          while (p && parts.length < 3 && p !== document.body) {
            parts.unshift(p.tagName.toLowerCase() + (p.className ? "." + String(p.className).split(" ")[0] : ""))
            p = p.parentElement
          }
          return parts.join(">")
        })(),
      })
    }
  }
  return { measured, min: +min.toFixed(2), minPair, fails }
}

async function settle(page) {
  await page.waitForFunction(
    () =>
      !Array.from(document.querySelectorAll('[data-slot="skeleton"]')).some((el) => {
        const r = el.getBoundingClientRect()
        return r.width > 0 && r.height > 0
      }),
    null,
    { timeout: 15000 }
  )
  await sleep(250)
}

async function shot(page, name, label) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true })
  const res = await page.evaluate(CONTRAST)
  console.log(
    `${name} — замерено узлов ${res.measured}, минимальный контраст ${res.min}` +
      (res.minPair ? ` (${JSON.stringify(res.minPair.text)})` : "") +
      `, провалов ${res.fails.length}`
  )
  for (const f of res.fails) {
    console.log(
      `  ПРОВАЛ ${f.ratio}:1 нужно ${f.need} — ${f.size}px/${f.weight} «${f.text}» ${f.colorRgb} на ${f.bgRgb} [${f.path}]`
    )
  }
  return { label, url: page.url(), ...res }
}

const report = {}
const browser = await chromium.launch()

for (const theme of ["light", "dark"]) {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    storageState: "e2e/.auth.json",
  })
  await ctx.addInitScript((t) => {
    try {
      localStorage.setItem("theme", t)
    } catch {}
  }, theme)
  const page = await ctx.newPage()
  report[theme] = {}

  const ids = {}
  for (const [key, list] of [
    ["deal", "/deals"],
    ["contact", "/contacts"],
    ["company", "/companies"],
    ["project", "/projects"],
    ["invoice", "/invoices"],
  ]) {
    await page.goto(BASE + list, { waitUntil: "networkidle" })
    const href = await page.locator(`a[href^="${list}/"]`).first().getAttribute("href")
    ids[key] = href.slice(list.length + 1)
  }
  console.log(`[${theme}] id из списков: ${JSON.stringify(ids)}`)

  const screens = [
    ["dashboard", "/dashboard"],
    ["calendar", "/calendar"],
    ["deal", `/deals/${ids.deal}`],
    ["contact", `/contacts/${ids.contact}`],
    ["company", `/companies/${ids.company}`],
    ["project", `/projects/${ids.project}`],
    ["invoice", `/invoices/${ids.invoice}`],
  ]
  for (const [name, url] of screens) {
    await page.goto(BASE + url, { waitUntil: "networkidle" })
    await settle(page)
    const heading = await page.locator("h1").first().innerText()
    report[theme][name] = await shot(page, `${theme}-${name}`, heading)
    report[theme][name].heading = heading
  }

  // Скелет: держим ответ deals.getById, пока деталь рендерит DetailSkeleton.
  let release = () => {}
  const gate = new Promise((r) => (release = r))
  await ctx.route("**/api/trpc/**", async (route) => {
    const names = (new URL(route.request().url()).pathname.split("/api/trpc/")[1] ?? "").split(",")
    if (!names.includes("deals.getById")) return route.fallback()
    await gate
    await route.fallback()
  })
  await page.goto(`${BASE}/deals/${ids.deal}`, { waitUntil: "domcontentloaded" })
  await sleep(900)
  const caption = await page.getByText("Загружается сделка").isVisible().catch(() => false)
  const buttons = await page.locator('[data-slot="skeleton"] button').count()
  const skeletonCount = await page.locator('[data-slot="skeleton"]').count()
  await page.screenshot({ path: path.join(OUT, `${theme}-skeleton-deal.png`), fullPage: true })
  console.log(
    `[${theme}] скелет: подпись ${caption}, блоков ${skeletonCount}, кнопок внутри ${buttons} → ${theme}-skeleton-deal.png`
  )
  report[theme].skeleton = { caption, skeletonCount, buttons }
  release()
  await ctx.unroute("**/api/trpc/**")
  await settle(page)

  // Граница ошибки: портим ОДИН ответ invoices.getById — клиент падает на
  // invoice.items.map во время рендера, граница обязана назвать раздел.
  let corrupted = 0
  let trpcHits = 0
  await ctx.route("**/api/trpc/**", async (route) => {
    const names = (new URL(route.request().url()).pathname.split("/api/trpc/")[1] ?? "").split(",")
    trpcHits += 1
    if (!names.includes("invoices.getById") || corrupted > 0) return route.fallback()
    corrupted += 1
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([{ result: { data: { json: {}, meta: { v: 1 } } } }]),
    })
  })
  await page.goto(`${BASE}/invoices/${ids.invoice}`, { waitUntil: "networkidle" }).catch(() => {})
  await sleep(1200)
  const boundaryHeading = await page.locator("h1").first().innerText().catch(() => "")
  const retryVisible = await page.getByRole("button", { name: "Попробовать снова" }).isVisible().catch(() => false)
  report[theme].boundary = await shot(page, `${theme}-error-boundary`, boundaryHeading)
  report[theme].boundary.heading = boundaryHeading
  report[theme].boundary.retryVisible = retryVisible
  console.log(`[${theme}] граница: «${boundaryHeading}», кнопка retry ${retryVisible}`)

  // retry vs reset: Next 16 обещает, что retry перезапрашивает содержимое.
  // Считаем, сколько обращений к /api/trpc/ даёт клик по уже починенному источнику.
  const hitsBefore = trpcHits
  await page.getByRole("button", { name: "Попробовать снова" }).click()
  await sleep(2500)
  const afterRetryHeading = await page.locator("h1").first().innerText().catch(() => "")
  const retryRefetch = trpcHits - hitsBefore
  await page.screenshot({ path: path.join(OUT, `${theme}-after-retry.png`), fullPage: true })
  console.log(
    `[${theme}] после retry: запросов к tRPC ${retryRefetch}, заголовок «${afterRetryHeading}» → ${theme}-after-retry.png`
  )
  report[theme].boundary.afterRetry = { heading: afterRetryHeading, trpcRequests: retryRefetch }

  // Полная перезагрузка: кэш React Query (staleTime 30 s) сброшен, данные живые.
  await ctx.unroute("**/api/trpc/**")
  await page.reload({ waitUntil: "networkidle" })
  await settle(page)
  const afterReload = await page.locator("h1").first().innerText()
  await page.screenshot({ path: path.join(OUT, `${theme}-after-reload.png`), fullPage: true })
  console.log(`[${theme}] после перезагрузки: «${afterReload}»`)
  report[theme].boundary.afterReload = afterReload

  await ctx.close()
}

await browser.close()
fs.writeFileSync(path.join(".evidence", "corvid-w3", `contrast-w3${process.env.LIVE_TAG ?? ""}.json`), JSON.stringify(report, null, 2))
const flat = Object.entries(report).flatMap(([theme, screens]) =>
  Object.entries(screens).map(([name, r]) => [`${theme}/${name}`, r])
)
const bad = flat.filter(([, r]) => Array.isArray(r.fails) && r.fails.length > 0)
console.log(`\nэкранов снято: ${flat.length}, с провалами контраста: ${bad.length}`)
for (const [name, r] of bad) console.log(`  ${name}: ${r.fails.length}`)
