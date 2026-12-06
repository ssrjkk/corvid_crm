import { describe, expect, it } from "vitest"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

/**
 * Гейт ссылок на замеры: любой путь вида `.evidence/...`, названный в поставке,
 * обязан существовать на диске и лежать в git.
 *
 * Класс дефекта найден при аудите документации 06.12.2026: 26 цитат влели в
 * `.evidence/corvid-ui/…` — `180-before.log`, `ui-probe7.json`,
 * `168-scan-sub24-fixed.log`, `aria-hidden-probe.json`, `178-dash_dashboard.html`
 * и другие. Каталог живёт только на машине разработчика: `git log --diff-filter=A
 * -- '.evidence/corvid-ui/*'` даёт ноль коммитов, то есть эти артефакты никогда
 * не входили в поставку. Для читателя на GitHub такая ссылка — не «устаревшая»,
 * а ведущая в никуда: она обещает доказательство числа, которого он не увидит.
 *
 * Почему это не ловилось ничем: цитата в комментарии — строка текста, она не
 * исполняется, не падает и не краснеет. `doc-refs.test.ts` проверяет адреса
 * `файл.ts:NN` (несуществующий код), а счётчики — `docs-counters.test.ts`.
 * Ссылка на артефакт не попадала ни под одну проверку.
 *
 * Что делать при красном: либо привезти артефакт в репозиторий (`.gitignore`
 * прячет внутри `.evidence` снимки и `screens/` — для цитаты нужен `git add -f`),
 * либо убрать путь из текста и сослаться на живой гейт, который
 * воспроизводит цифру. Сами числа при этом не подделываются: правка этого
 * репозитория оставила все замеры на месте, изменился только адрес.
 */

const ROOT = process.cwd()
const SELF = "tests/unit/evidence-refs.test.ts"
const SKIP_DIRS = new Set(["node_modules", ".next", "generated", "coverage", "dist", "build", ".evidence", ".git"])
const EXT = /\.(tsx?|md|html|mjs|css|json)$/

function walk(absDir: string, acc: string[] = []): string[] {
  if (!fs.existsSync(absDir)) return acc
  for (const ent of fs.readdirSync(absDir, { withFileTypes: true })) {
    const full = path.join(absDir, ent.name)
    if (ent.isDirectory()) {
      if (!SKIP_DIRS.has(ent.name)) walk(full, acc)
    } else if (EXT.test(ent.name)) {
      acc.push(path.relative(ROOT, full).replace(/\\/g, "/"))
    }
  }
  return acc
}

const ROOT_DIRS = ["src", "tests", "e2e", "scripts", "docs", "prisma", ".agents"]

/** Поставка: исходники, спеки, README, витрина, скилл. Файл гейта исключён — сам в себе он не цитата. */
const SOURCES = [
  ...ROOT_DIRS.map((d) => walk(path.join(ROOT, d))).flat(),
  ...fs
    .readdirSync(ROOT)
    .filter((f) => f.endsWith(".md"))
    .map((f) => f),
]
  .filter((rel) => rel !== SELF)
  .sort()

/** Путь внутри `.evidence/`: символы только латинские и обычные для имени файла. */
const CITE = /\.evidence\/([A-Za-z0-9_.\-/]+)/g

function clean(raw: string): string {
  return raw.replace(/[.,;:)]+$/, "").replace(/\/$/, "")
}

function citations(): { rel: string; line: number; target: string }[] {
  const out: { rel: string; line: number; target: string }[] = []
  for (const rel of SOURCES) {
    const lines = fs.readFileSync(path.join(ROOT, rel), "utf8").split(/\r?\n/)
    lines.forEach((line, idx) => {
      for (const m of line.matchAll(CITE)) out.push({ rel, line: idx + 1, target: clean(m[1]) })
    })
  }
  return out
}

function trackedPaths(): Set<string> {
  const out = execFileSync("git", ["ls-files", "-z", "--", ".evidence"], { cwd: ROOT })
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
  return new Set(out)
}

/** Разборка одного пути: null = цитата живая, иначе — чем именно она мертва. */
function classify(target: string, abs: string, tracked: Set<string>): string | null {
  const posix = path.posix.join(".evidence", target)
  if (!fs.existsSync(abs)) return `${posix} — файла нет на диске`
  // Каталог требовать в git бессмысленно: он виден, только если в нём есть
  // отслеживаемый файл, а сами папки git не хранит.
  if (!fs.statSync(abs).isFile()) return null
  return tracked.has(posix) ? null : `${posix} — есть локально, но не в git: читатель его не получит`
}

/** Разборка: что из названного не дошло до читателя. Пустой список = все цитаты живые. */
function deadCitations(hits: { rel: string; line: number; target: string }[]): string[] {
  const tracked = trackedPaths()
  const bad: string[] = []
  for (const h of hits) {
    const abs = path.join(ROOT, ".evidence", ...h.target.split("/"))
    const why = classify(h.target, abs, tracked)
    if (why) bad.push(`${h.rel}:${h.line}: ${why}`)
  }
  return bad
}

describe("ссылки на замеры ведут в поставку", () => {
  const hits = citations()

  it("обход видит поставку, а не пустоту (анти-вакуум)", () => {
    // Красный гейт от зелёного отличается числами, а не фактом «список пуст»:
    // сломанный обход даёт ровно те же нули, что идеальный репозиторий.
    expect(SOURCES.length, "обход не нашёл исходников поставки").toBeGreaterThan(300)
    expect(hits.length, "ни одной цитаты `.evidence/` — регэксп или обход сломаны").toBeGreaterThanOrEqual(4)
    expect(new Set(hits.map((h) => h.rel)).size).toBeGreaterThanOrEqual(3)
  })

  it("каждая цитата `.evidence/…` разрешается в файл из поставки", () => {
    const bad = deadCitations(hits)
    expect(bad, `цитаты ведут в никуда: ${bad.join(" | ")}`).toEqual([])
  })

  it("гейт видит несуществующий и неотрепозиториенный путь (самопроверка)", () => {
    const tracked = new Set([".evidence/corvid-w4/SCALE.md"])
    const real = path.join(ROOT, ".evidence", "corvid-w4", "SCALE.md")
    // Обе ветки меряются на синтетических входах: опираться на локальный файл
    // вне git нельзя — в свежей копии репозитория его нет, и проверка была бы
    // зелёной дома и красной в CI.
    expect(classify("corvid-ui/168-scan-before.log", path.join(ROOT, ".evidence", "corvid-ui", "nope.log"), tracked))
      .toMatch(/файла нет на диске/)
    expect(classify("corvid-ui/mutation-sweep.log", real, new Set())).toMatch(/не в git/)
    expect(classify("corvid-w4/SCALE.md", real, tracked)).toBeNull()
    expect(classify("corvid-w4", path.join(ROOT, ".evidence", "corvid-w4"), tracked)).toBeNull()

    const planted = [
      { rel: "e2e/crm.spec.ts", line: 1, target: "corvid-ui/168-scan-before.log" },
      { rel: "README.ru.md", line: 1, target: "corvid-w4/SCALE.md" },
    ]
    const bad = deadCitations(planted)
    expect(bad.length, `поймано ${bad.length} вместо одного: ${bad.join(" | ")}`).toBe(1)
    expect(bad[0]).toMatch(/corvid-ui\/168-scan-before\.log/)
  })
})
