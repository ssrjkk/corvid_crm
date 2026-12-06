import { describe, expect, it } from "vitest"
import fs from "node:fs"
import path from "node:path"

/**
 * Связка @trpc/* обязана двигаться одним шагом.
 *
 * Замер на PR #16 (Dependabot, группа npm-minor-patch): client поднялся до
 * 11.32.2, react-query — до 11.28.5, а server остался на 11.28.5. Пир-зависимости
 * tRPC требуют *ровно той же* версии (`@trpc/client@11.32.2` → peer
 * `@trpc/server@11.32.2`), и установка упала с `npm error ERESOLVE` ещё до
 * первого шага CI. Виноват не Dependabot: так же разъезжаются версии после
 * любой ручной правки одного из трёх диапазонов.
 *
 * Поэтому проверяются оба слоя: диапазоны в package.json и фактические версии,
 * которые реально отдаст установка по package-lock.json.
 */

const ROOT = process.cwd()
const TRPC = ["@trpc/client", "@trpc/server", "@trpc/react-query"] as const

/** Нужны только эти поля; полную схему манифеста описывать незачем. */
type Manifest = {
  dependencies?: Record<string, string>
  packages?: Record<string, { version?: string }>
}

function readJson(rel: string): Manifest {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8")) as Manifest
}

/**
 * Версии из `packages` лок-файла: ключ `node_modules/@trpc/server`. Берётся
 * запись самого лок-файла, а не установленного node_modules — так гейт
 * работает и на чистой поставке без установки.
 */
function lockedVersions(lock: Manifest): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of TRPC) {
    out[name] = lock.packages?.[`node_modules/${name}`]?.version ?? "?"
  }
  return out
}

function mismatch(versions: Record<string, string>): string[] {
  const values = TRPC.map((name) => versions[name])
  return new Set(values).size === 1 ? [] : [`разъехались: ${JSON.stringify(versions)}`]
}

describe("связка @trpc/* движется одним шагом", () => {
  it("анти-вакуум: все три пакета объявлены в package.json и в лок-файле", () => {
    const pkg = readJson("package.json")
    const lock = readJson("package-lock.json")
    for (const name of TRPC) {
      expect(pkg.dependencies?.[name], `${name} нет в dependencies`).toBeTruthy()
      expect(lock.packages?.[`node_modules/${name}`]?.version, `${name} нет в лок-файле`).toBeTruthy()
    }
  })

  it("диапазоны в package.json одинаковые", () => {
    const pkg = readJson("package.json")
    const ranges = Object.fromEntries(TRPC.map((name) => [name, pkg.dependencies[name] as string]))
    expect(mismatch(ranges), "у @trpc/* разные диапазоны — один пакет уедет вперёд").toEqual([])
  })

  it("фактические версии в package-lock.json одинаковые", () => {
    expect(mismatch(lockedVersions(readJson("package-lock.json")))).toEqual([])
  })

  it("детектор ловит разъезд (самопроверка)", () => {
    const drifted = { "@trpc/client": "11.32.2", "@trpc/server": "11.28.5", "@trpc/react-query": "11.28.5" }
    expect(mismatch(drifted), "подсаженный разъезд не замечен").not.toEqual([])
    expect(mismatch({ "@trpc/client": "11.32.2", "@trpc/server": "11.32.2", "@trpc/react-query": "11.32.2" })).toEqual([])
    // Пропущенный пакет не должен превращаться в «всё совпало».
    expect(mismatch({ "@trpc/client": "11.32.2", "@trpc/server": "?", "@trpc/react-query": "11.32.2" })).not.toEqual([])
  })
})
