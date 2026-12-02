import { chromium } from "@playwright/test"
import { resolve } from "node:path"

// Тот же способ замера, что в e2e/crm.spec.ts:59: HTML-ответ сервера, а не живой DOM.
const b = await chromium.launch()
const home = await (await b.newContext({ baseURL: "http://localhost:3000" })).newPage()
const homeRes = await home.goto("/")
const homeHtml = await homeRes.text()
const admin = await b.newContext({
  baseURL: "http://localhost:3000",
  storageState: resolve("e2e/.auth.json"),
})
const dashRes = await (await admin.newPage()).goto("/dashboard")
const dashHtml = await dashRes.text()

const pairs = (html) => {
  const chunks = html.match(/<script\b[^>]*\bsrc=[^>]*>/g) ?? []
  const hashed = chunks.filter((s) => /\bintegrity=/.test(s))
  const sheets = html.match(/<link\b[^>]*\brel="stylesheet"[^>]*>/g) ?? []
  const sheetHashed = sheets.filter((s) => /\bintegrity=/.test(s))
  const inline = (html.match(/<script(?![^>]*\bsrc=)[^>]*>/g) ?? []).length
  return { chunk: `${hashed.length}/${chunks.length}`, sheet: `${sheetHashed.length}/${sheets.length}`, inline }
}
console.log("/", JSON.stringify(pairs(homeHtml)))
console.log("/dashboard", JSON.stringify(pairs(dashHtml)))
await b.close()
