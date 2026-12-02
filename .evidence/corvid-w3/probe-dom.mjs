import { chromium } from "@playwright/test"

const b = await chromium.launch()
const ctx = await b.newContext({ baseURL: "http://localhost:3000", storageState: "e2e/.auth.json" })
const page = await ctx.newPage()
await page.goto("/deals")
await page.locator('a[href^="/deals/"]').first().click()
await page.waitForLoadState("networkidle")
const info = await page.evaluate(() => {
  const t = document.querySelector("h1")?.textContent?.trim() ?? ""
  const hits = [...document.querySelectorAll("*")].filter(
    (el) => el.children.length === 0 && el.textContent.trim() === t,
  )
  return {
    title: t,
    url: location.pathname,
    mains: document.querySelectorAll("main").length,
    h1s: [...document.querySelectorAll("h1")].map((h) => h.textContent.trim()),
    hits: hits.map((el) => ({
      tag: el.tagName,
      cls: el.className,
      visible: el.offsetParent !== null,
      hiddenAncestor: !!el.closest('[hidden],[aria-hidden="true"],[style*="display: none"]'),
      chain: (() => {
        const out = []
        let n = el
        while (n && n !== document.body) {
          out.push(`${n.tagName.toLowerCase()}${n.id ? "#" + n.id : ""}.${String(n.className).split(" ").slice(0, 3).join("_")}`)
          n = n.parentElement
        }
        return out.join(" < ")
      })(),
    })),
  }
})
console.log(JSON.stringify(info, null, 2))
await b.close()
