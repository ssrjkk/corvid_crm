import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"

/**
 * Гейт `theme-color`: литералы в `src/app/layout.tsx` обязаны совпадать с
 * токеном `--background` из `globals.css`.
 *
 * Зачем отдельная проверка: `theme-color` нельзя взять из CSS-переменной —
 * браузеры читают в `<meta>` только sRGB, а oklch там игнорируют. Значит в
 * коде живёт вторая копия цвета фона, и перекраска темы (V35 это уже делала)
 * оставляет системную полосу прежнего оттенка. Заметить глазами невозможно:
 * на десктопе `theme-color` не рисуется вообще, дефект виден только на
 * мобильном. Поэтому здесь тот же oklch→sRGB, что и в CSS-движке, и сравнение
 * по каналам.
 */

const CSS = fs.readFileSync(path.join(process.cwd(), "src", "app", "globals.css"), "utf8")
const LAYOUT = fs.readFileSync(path.join(process.cwd(), "src", "app", "layout.tsx"), "utf8")

function oklchToRgb(l: number, c: number, h: number): [number, number, number] {
  const a = c * Math.cos((h * Math.PI) / 180)
  const b = c * Math.sin((h * Math.PI) / 180)
  const lk = l + 0.3963377774 * a + 0.2158037573 * b
  const mk = l - 0.1055613458 * a - 0.0638541728 * b
  const sk = l - 0.0894841775 * a - 1.291485548 * b
  const [L3, M3, S3] = [lk ** 3, mk ** 3, sk ** 3]
  const lin = [
    4.0767416621 * L3 - 3.3077115913 * M3 + 0.2309699292 * S3,
    -1.2684380046 * L3 + 2.6097574011 * M3 - 0.3413193965 * S3,
    -0.0041960863 * L3 - 0.7034186147 * M3 + 1.707614701 * S3,
  ]
  return lin.map((v) => {
    const g = v > 0.0031308 ? 1.055 * Math.max(v, 0) ** (1 / 2.4) - 0.055 : 12.92 * v
    return Math.max(0, Math.min(255, Math.round(g * 255)))
  }) as [number, number, number]
}

function hexToRgb(hex: string): [number, number, number] {
  const m = hex.replace("#", "")
  return [0, 2, 4].map((i) => parseInt(m.slice(i, i + 2), 16)) as [number, number, number]
}

/** Токен `--background` внутри блока селектора (`:root` или `.dark`). */
function backgroundOf(selector: ":root" | ".dark"): [number, number, number] {
  const start = CSS.indexOf(selector + " {")
  expect(start, `в globals.css нет блока ${selector}`).toBeGreaterThan(-1)
  const body = CSS.slice(start, CSS.indexOf("}", start))
  const m = body.match(/--background:\s*oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)\)/)
  expect(m, `в блоке ${selector} нет --background в oklch`).not.toBeNull()
  return oklchToRgb(Number(m![1]), Number(m![2]), Number(m![3]))
}

/** Литерал `theme-color` по подстроке media-запроса. */
function themeColorOf(media: string): string | null {
  const m = LAYOUT.match(new RegExp(`media: "\\(${media}[^"]*\\)",\\s*color: "(#[0-9a-fA-F]{6})"`))
  return m ? m[1] : null
}

describe("theme-color совпадает с токеном фона", () => {
  it("оба режима объявлены", () => {
    expect(themeColorOf("prefers-color-scheme: light")).toMatch(/^#[0-9a-f]{6}$/i)
    expect(themeColorOf("prefers-color-scheme: dark")).toMatch(/^#[0-9a-f]{6}$/i)
    expect(LAYOUT).toMatch(/colorScheme: "light dark"/)
  })

  it("литералы равны фону своей темы", () => {
    const pairs: Array<[string, ":root" | ".dark"]> = [
      ["prefers-color-scheme: light", ":root"],
      ["prefers-color-scheme: dark", ".dark"],
    ]
    for (const [media, scope] of pairs) {
      const declared = hexToRgb(themeColorOf(media) ?? "#000000")
      const token = backgroundOf(scope)
      const drift = declared.map((v, i) => Math.abs(v - token[i]))
      expect(drift, `${media}: расхождение по каналам ${drift.join("/")} против фона темы`).toEqual([
        0, 0, 0,
      ])
    }
  })

  it("конвертер и детектор не врут (самопроверка)", () => {
    expect(oklchToRgb(1, 0, 0)).toEqual([255, 255, 255])
    expect(oklchToRgb(0, 0, 0)).toEqual([0, 0, 0])
    expect(hexToRgb("#f9f7f3")).toEqual([249, 247, 243])
    // Подсадка: заведомо чужой цвет обязан расходиться с токеном больше нуля,
    // иначе сравнение выше — декорация.
    const drift = hexToRgb("#ffffff").map((v, i) => Math.abs(v - backgroundOf(":root")[i]))
    expect(drift.some((d) => d > 0), "гейт не замечает подменённый цвет").toBe(true)
    expect(themeColorOf("prefers-color-scheme: sepia")).toBeNull()
  })
})
