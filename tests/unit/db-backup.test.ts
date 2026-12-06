import { describe, expect, it } from "vitest"
import { backupFileName, selectBackupsToDelete } from "../../scripts/db-backup.mjs"

/**
 * V27 «Ресурсы»: чистая логика db:backup — ротация «хранить N свежих»
 * и формат имени. Сам скрипт (checkpoint + копия) гоняется только вручную
 * через npm run db:backup и в тестах не выполняется.
 */
describe("selectBackupsToDelete", () => {
  const files = [
    "corvid-20261114-103000.db",
    "corvid-20261113-220001.db",
    "corvid-20261112-091500.db",
    "corvid-20261111-180045.db",
  ]

  it("хранит keep самых свежих, удаляет остальные", () => {
    expect(selectBackupsToDelete(files, 2)).toEqual([
      "corvid-20261112-091500.db",
      "corvid-20261111-180045.db",
    ])
  })

  it("keep больше количества — удалять нечего", () => {
    expect(selectBackupsToDelete(files, 10)).toEqual([])
    expect(selectBackupsToDelete(files, files.length)).toEqual([])
  })

  it("keep = 0 удаляет всё", () => {
    expect(selectBackupsToDelete(files, 0)).toHaveLength(4)
  })

  it("пустой список — пустое удаление", () => {
    expect(selectBackupsToDelete([], 3)).toEqual([])
  })

  it("порядок входа не важен: удаляются старые, а не хвост списка", () => {
    // Прежняя версия сортировала тот же массив, на котором проверяла, — то есть
    // тестировала Array.prototype.sort, а не ротацию. Боевой вход — readdirSync,
    // чей порядок не обещан, поэтому подаём перемешанный.
    const shuffled = [files[2], files[0], files[3], files[1]]
    expect(selectBackupsToDelete(shuffled, 2)).toEqual([
      "corvid-20261112-091500.db",
      "corvid-20261111-180045.db",
    ])
  })

  it("входной массив не мутируется: функция чистая, как обещает докблок", () => {
    const input = [...files]
    selectBackupsToDelete(input, 1)
    expect(input).toEqual(files)
  })
})

describe("backupFileName", () => {
  it("формат corvid-YYYYMMDD-HHmmss.db с паддингом", () => {
    const name = backupFileName(new Date(2026, 10, 14, 9, 5, 3))
    expect(name).toBe("corvid-20261114-090503.db")
    expect(name).toMatch(/^corvid-\d{8}-\d{6}\.db$/)
  })

  it("ротация разбирает имена, реально созданные backupFileName", () => {
    // Composition-контракт main(): пишет имена backupFileName(), чистит их же
    // через selectBackupsToDelete(readdirSync(...)). На живой генерации ловится
    // и потеря паддинга — месяц или час без нуля сбивают лексикографику, и
    // ротация начинает удалять свежие копии.
    const dates = [
      new Date(2026, 10, 9, 8, 7, 6),
      new Date(2026, 10, 12, 23, 59, 59),
      new Date(2026, 10, 14, 9, 5, 3),
      new Date(2026, 10, 30, 0, 0, 1),
    ]
    const names = dates.map(backupFileName)
    expect([...names].sort()).toEqual(names)
    expect(selectBackupsToDelete([...names].reverse(), 2)).toEqual([names[1], names[0]])
  })
})
