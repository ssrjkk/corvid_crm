import { chromium } from "@playwright/test"

const BASE = process.env.LIVE_BASE ?? "http://localhost:3000"

const b = await chromium.launch()
const ctx = await b.newContext({ baseURL: BASE, storageState: "e2e/.auth.json" })
const page = await ctx.newPage()

// 1. Создаём счёт так же, как это делает crm.spec: он станет верхней карточкой
//    списка, потому что getAll сортирует по createdAt desc.
const create = await page.request.post("/api/trpc/invoices.create", {
  data: {
    json: {
      note: "REPRO-head",
      items: [{ name: "REPRO Работа", qty: 1, price: 1000 }],
    },
  },
})
const created = await create.json()
const tempId = created?.result?.data?.json?.id
console.log("create ok:", create.ok(), "tempId:", tempId)

// 2. Что берёт старый селектор (первая карточка)?
await page.goto("/invoices")
const firstHref = await page.locator('a[href^="/invoices/"]').first().getAttribute("href")
const pickedId = firstHref.slice("/invoices/".length)
console.log("первая карточка списка:", firstHref)
console.log("это тот же id, что только что создан:", pickedId === tempId)

// 3. afterEach-свип удаляет строку до того, как тест успевает перейти по id.
const del = await page.request.post("/api/trpc/invoices.delete", { data: { json: { id: tempId } } })
console.log("delete ok:", del.ok())

// 4. Переход по украденному id — что реально на экране?
await page.goto("/invoices/" + pickedId)
await page.waitForLoadState("networkidle")
const seen = await page.evaluate(() => ({
  h1: [...document.querySelectorAll("h1")].map((e) => e.textContent),
  bodyHasNotFound: document.body.textContent.includes("не найден"),
}))
console.log("h1 после goto:", JSON.stringify(seen.h1), "| ветка «не найден»:", seen.bodyHasNotFound)

// 5. Якорь по надписи эталонной записи — что берёт новый селектор?
await page.goto("/invoices")
const anchored = await page
  .locator('a[href^="/invoices/"]')
  .filter({ hasText: "INV-0001" })
  .first()
  .getAttribute("href")
console.log("якорь INV-0001:", anchored)

await b.close()
