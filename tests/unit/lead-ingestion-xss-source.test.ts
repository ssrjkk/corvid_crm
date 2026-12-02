import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"

/**
 * §6.3 «XSS proof» на стороне приёма — по исходникам, а не по впечатлению.
 *
 * Поведенческий тест («XSS-нагрузка хранится как есть») доказывает только то, что
 * запись не калечит данные. Опасность XSS живёт в другом месте — в sink: месте,
 * где строка становится разметкой. Поэтому проверяется отсутствие самих sink'ов:
 * в corvid их ноль во всём `src` (в отличие от verso, где один статический
 * JSON-LD на лендинге). Второй канал — Telegram, где текст мог бы стать
 * разметкой через `parse_mode`: он закрыт поведенчески, проверкой фактического
 * тела запроса в tests/server/verso-webhook.test.ts («заявка становится лидом,
 * уведомление уходит ровно один раз», `expect(sent.parse_mode).toBeUndefined()`).
 * Поиск же по исходнику нашёл бы слово и в комментариях, поэтому как гейт он
 * здесь не используется.
 */

const SRC = path.join(process.cwd(), "src")
const SINK = /dangerouslySetInnerHTML|\.innerHTML|\.outerHTML|\beval\(|document\.write/

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (/\.tsx?$/.test(entry.name)) out.push(full)
  }
  return out
}

const files = walk(SRC)
const rel = (file: string) => path.relative(SRC, file).replace(/\\/g, "/")

describe("XSS/инъекция-доказательство по исходникам (§6.3)", () => {
  it("дерево src найдено и не пусто", () => {
    // Без этого «ноль sink'ов» мог бы означать «файлов не увидели».
    expect(files.length).toBeGreaterThan(50)
    expect(files.map(rel)).toContain("app/api/webhooks/verso/route.ts")
    expect(files.map(rel)).toContain("lib/telegram.ts")
  })

  it("во всём src нет ни одного HTML-sink", () => {
    const dirty = files.filter((file) => SINK.test(fs.readFileSync(file, "utf8")))
    expect(dirty.map(rel)).toEqual([])
  })

  it("путь приёма заявки не вызывает командную оболочку", () => {
    const ingestion = files.filter((file) => {
      const r = rel(file)
      return r.startsWith("app/api/") || r.startsWith("lib/verso-webhook") || r === "lib/telegram.ts"
    })
    expect(ingestion.length).toBeGreaterThan(0)
    const shells = ingestion.filter((file) =>
      /child_process|execSync|spawnSync|\bexec\(/.test(fs.readFileSync(file, "utf8")),
    )
    expect(shells.map(rel)).toEqual([])
  })
})
