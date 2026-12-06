import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

/**
 * `.github/dependabot.yml` — единственный файл репозитория, который исполняется
 * вне CI и не имеет своего запуска: при ошибке схемы GitHub рисует красный
 * check на коммите и молча перестаёт приносить обновления зависимостей.
 * Никакой шаг ci.yml этого не видит, поэтому гейт живёт здесь.
 *
 * Живой замер 07.12.2026 (коммит main be0c393): ветка groups обязана
 * принимать только ключи схемы, а в `groups.npm-minor-patch` стоял `exclude`
 * вместо `exclude-patterns` — GitHub ответил «contains additional properties
 * ["exclude"] outside of the schema when none are allowed» и вырубил весь
 * поток, не только группу.
 *
 * Парсера YAML в зависимостях нет, и ради двух проверок он здесь не нужен:
 * конфиг плоский, поэтому достаточно сканера отступов. Он намеренно проверяет
 * имена ключей по белому списку, а не значения: именно лишнее имя ломает схему.
 */

const CONFIG_PATH = resolve(".github/dependabot.yml")

type Entry = { key: string; depth: number; parents: string[] }

/** Ключи, допускаемые схемой Dependabot на своих уровнях. */
const ALLOWED: Record<string, Set<string>> = {
  "": new Set(["version", "updates", "registries"]),
  updates: new Set([
    "package-ecosystem",
    "directory",
    "schedule",
    "allow",
    "ignore",
    "labels",
    "assignees",
    "reviewers",
    "milestone",
    "commit-message",
    "open-pull-requests-limit",
    "rebase-persistent-branch-size",
    "versioning-strategy",
    "insecure-external-code-execution",
    "groups",
    "cooldown",
  ]),
  schedule: new Set(["interval", "day", "time", "timezone"]),
  ignore: new Set(["dependency-name", "versions", "update-types"]),
  "commit-message": new Set(["prefix", "prefix-development", "include-scope"]),
  // Уровень внутри именованной группы: `groups.<имя>.<ключ>`.
  group: new Set([
    "patterns",
    "exclude-patterns",
    "update-types",
    "applies-to",
    "dependency-type",
  ]),
}

/**
 * Разбор отступов: «- » считается уровнем, комментарии и скалярные элементы
 * (`- "dependencies"`) пропускаются. Возвращает плоский список записей с
 * цепочкой родительских ключей — её хватает, чтобы опознать уровень.
 */
function readEntries(text: string): Entry[] {
  const stack: { key: string; indent: number }[] = []
  const entries: Entry[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const withoutComment = rawLine.replace(/(^|\s)#.*$/, "")
    if (withoutComment.trim() === "") continue
    const indent = withoutComment.match(/^\s*/)![0].length
    const isListItem = /^\s*-\s/.test(withoutComment)
    const body = withoutComment.trim().replace(/^-\s*/, "")
    // Скалярный элемент списка («- "dependencies"») — не ключ, не проверяем.
    if (!/^[\w-]+\s*:/.test(body)) continue
    const key = body.match(/^([\w-]+)\s*:/)![1]
    // Элемент списка висит на отступе самого маркера, его ключи — глубже на 2.
    const effective = isListItem ? indent + 2 : indent
    while (stack.length > 0 && stack[stack.length - 1].indent >= effective) stack.pop()
    const parents = stack.map((level) => level.key)
    entries.push({ key, depth: parents.length, parents })
    if (!isListItem) stack.push({ key, indent: effective })
  }
  return entries
}

/** Уровень записи: «group» для ключей внутри именованной группы, иначе — родитель. */
function levelOf(entry: Entry): string {
  const immediate = entry.parents[entry.parents.length - 1]
  if (immediate === "groups") return "<имя группы>"
  if (entry.parents.includes("groups")) return "group"
  return immediate ?? ""
}

const entries = readEntries(readFileSync(CONFIG_PATH, "utf8"))

describe("dependabot: конфиг проходит схему GitHub", () => {
  it("файл разобран и не пустой (анти-вакуум)", () => {
    // Молчание на пустом входе = зелёный без проверки. Сканер обязан увидеть
    // обе экосистемы и хотя бы одну группу.
    expect(entries.length).toBeGreaterThan(10)
    expect(entries.filter((entry) => entry.key === "package-ecosystem")).toHaveLength(2)
  })

  it("на каждом уровне стоят только ключи из схемы", () => {
    const offenders: string[] = []
    for (const entry of entries) {
      const level = levelOf(entry)
      if (level === "<имя группы>") continue
      const allowed = ALLOWED[level]
      if (allowed === undefined) {
        offenders.push(`${entry.parents.join(" → ") || "корень"} / ${entry.key}`)
        continue
      }
      if (!allowed.has(entry.key)) {
        offenders.push(
          `${entry.parents.join(" → ") || "корень"} / ${entry.key} (уровень: ${level})`
        )
      }
    }
    expect(offenders, `ключей вне схемы Dependabot: ${offenders.join("; ")}`).toEqual([])
  })

  it("version: 2 объявлен", () => {
    const version = entries.find((entry) => entry.key === "version")
    expect(version).toBeDefined()
    expect(readFileSync(CONFIG_PATH, "utf8")).toMatch(/^version:\s*2\s*$/m)
  })
})

/**
 * Класс поломки из PR #16: `npm-minor-patch` поднял `@trpc/client` до 11.32.2,
 * а `@trpc/react-query` остался на 11.28.5 — они требуют `@trpc/server`
 * точными версиями, и `npm ci` упал на ERESOLVE. Лечится это только парой:
 * пакеты исключены из общего потока И собраны в свою группу.
 */
const text = readFileSync(CONFIG_PATH, "utf8")

/**
 * Текст группы: от её заголовка до следующей строки не глубже него. Пустая
 * строка возвращается, когда заголовка нет, — тесты ниже обязаны это проверять,
 * иначе отсутствие группы выглядело бы как «в блоке нет лишнего».
 */
function blockOf(header: string): string {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((line) => line.trimEnd() === header)
  if (start === -1) return ""
  const indent = lines[start].match(/^\s*/)![0].length
  let end = lines.length
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index]
    if (line.trim() === "") continue
    if (line.match(/^\s*/)![0].length <= indent) {
      end = index
      break
    }
  }
  return lines.slice(start, end).join("\n")
}

describe("dependabot: @trpc идут одним шагом", () => {
  it("есть отдельная группа для @trpc", () => {
    const trpcGroup = blockOf("      trpc:")
    expect(trpcGroup, "группы @trpc нет — peer-версии снова поедут разными шагами").not.toBe("")
    expect(trpcGroup).toMatch(/patterns:\s*\n?\s*-?\s*"?\@trpc\/\*/)
  })

  it("@trpc исключены из общего minor/patch-потока", () => {
    const npmGroup = blockOf("      npm-minor-patch:")
    expect(npmGroup, "группы npm-minor-patch нет").not.toBe("")
    expect(npmGroup).toMatch(/exclude-patterns:\s*\n?\s*-?\s*"?\@trpc\/\*/)
  })
})
