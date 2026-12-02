import { chromium } from "@playwright/test"
import { resolve } from "node:path"

// Зачем: a11y-спека на счёте упала flaky — h1 не появился за дефолтные 5 s expect.
// Число для ожидания должно быть замером, а не догадкой, иначе гейт врёт о скорости
// приложения или о своей хрупкости.
const BASE = process.env.LIVE_BASE ?? "http://localhost:3000"
const b = await chromium.launch()
const ctx = await b.newContext({ baseURL: BASE, storageState: resolve("e2e/.auth.json") })
const probe = await ctx.newPage()
await probe.goto("/invoices")
const invoiceHref = await probe.locator('a[href^="/invoices/"]').first().getAttribute("href")
await probe.goto("/deals")
const dealHref = await probe.locator('a[href^="/deals/"]').first().getAttribute("href")
await probe.close()

async function timeToHeading(href, text) {
  const page = await (await b.newContext({ baseURL: BASE, storageState: resolve("e2e/.auth.json") })).newPage()
  const t0 = Date.now()
  await page.goto(href)
  const heading = page.getByRole("heading", { level: 1 })
  const target = text ? heading.filter({ hasText: text }) : heading
  let ms = null
  try {
    await target.waitFor({ timeout: 30_000 })
    ms = Date.now() - t0
  } catch {
    ms = -1
  }
  await page.close()
  return ms
}

// 1 прогон один + 4 параллельно — то же давление, что у `npx playwright test` с 4 воркерами.
console.log("одиночку:", await timeToHeading(invoiceHref, "Счёт"), await timeToHeading(dealHref, ""))
const par = await Promise.all([1, 2, 3, 4].map(() => timeToHeading(invoiceHref, "Счёт")))
console.log("4 параллельно, мс до h1 «Счёт»:", par.join(", "))
console.log("максимум:", Math.max(...par))
await b.close()
