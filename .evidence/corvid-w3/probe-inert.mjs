import { chromium } from "@playwright/test"
const b = await chromium.launch()
const ctx = await b.newContext({ baseURL: "http://localhost:3000", storageState: "e2e/.auth.json" })
const page = await ctx.newPage()
await page.goto("/deals")
await page.locator('a[href^="/deals/"]').first().click()
await page.waitForLoadState("networkidle")
const out = await page.evaluate(() => {
  const span = [...document.querySelectorAll("span.line-clamp-2")].find((e) => e.textContent.includes("Демо-сайт"))
  const chain = []
  let n = span
  while (n && n !== document.body) {
    chain.push({
      tag: n.tagName.toLowerCase(),
      ariaHidden: n.getAttribute("aria-hidden"),
      inert: n.hasAttribute("inert") || "inert" in n,
      hidden: n.hasAttribute("hidden"),
      display: getComputedStyle(n).display,
    })
    n = n.parentElement
  }
  const links = [...document.querySelectorAll('main a[href^="/deals/"]')]
  const focusableHidden = links.filter((a) => a.offsetParent === null).length
  return { chain, totalDealLinks: links.length, focusableHidden }
})
console.log(JSON.stringify(out, null, 2))
await b.close()
