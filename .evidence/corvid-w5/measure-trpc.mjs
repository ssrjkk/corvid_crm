// Замер #186: сколько tRPC-запросов и сколько процедур в них делает живой обход
// приложения. Нужен, чтобы TRPC_WINDOW.limit не был круглой догадкой: ссылка на
// этот файл в src/lib/rate-limit.ts обязана вести к цифре, а не к намерению.
//
// usage: node .evidence/corvid-w5/measure-trpc.mjs   (сервер на :3000 уже запущен)
import { chromium } from "@playwright/test"
import fs from "node:fs"
import path from "node:path"

const BASE = process.env.MEASURE_BASE ?? "http://localhost:3000"
const AUTH = path.resolve("e2e/.auth.json")
if (!fs.existsSync(AUTH)) {
  console.error(`нет ${AUTH} — сначала npx playwright test --project=setup`)
  process.exit(2)
}

const PAGES = [
  "/dashboard", "/pipeline", "/deals", "/leads", "/invoices", "/contacts",
  "/companies", "/activities", "/tasks", "/tasks/board", "/calendar",
  "/projects", "/settings",
]

const browser = await chromium.launch()
const context = await browser.newContext({ storageState: AUTH, baseURL: BASE })
const page = await context.newPage()

let totalRequests = 0
let totalProcedures = 0
const perPage = []
const startedAt = Date.now()

for (const route of PAGES) {
  let requests = 0
  let procedures = 0
  const onReq = (req) => {
    const url = req.url()
    if (!url.includes("/api/trpc")) return
    requests += 1
    try {
      const input = new URL(url).searchParams.get("input")
      if (input) procedures += Object.keys(JSON.parse(input)).length
    } catch {
      procedures += 1
    }
  }
  page.on("request", onReq)
  await page.goto(route, { waitUntil: "networkidle" })
  page.off("request", onReq)
  perPage.push({ route, requests, procedures })
  totalRequests += requests
  totalProcedures += procedures
}

const elapsedMs = Date.now() - startedAt
console.log(JSON.stringify({
  base: BASE,
  pages: PAGES.length,
  perPage,
  totalRequests,
  totalProcedures,
  maxRequestsPerPage: Math.max(...perPage.map((p) => p.requests)),
  elapsedMs,
  // Один полный обход всех разделов за N секунд → сколько запросов в минуту
  // делал бы пользователь, листая приложение без пауз.
  perMinuteIfRepeated: Math.round((totalRequests / elapsedMs) * 60_000),
}, null, 2))

await browser.close()
