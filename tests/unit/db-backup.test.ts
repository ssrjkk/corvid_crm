import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import {
  BACKUP_NAME_RE,
  backupFileName,
  diffSnapshot,
  firstFreeBackupName,
  parseKeep,
  selectBackupsToDelete,
} from "../../scripts/db-backup.mjs"
import { parseRestoreArgs } from "../../scripts/db-restore.mjs"

/**
 * V27 «Ресурсы», волна A: чистая логика db:backup — ротация «хранить N свежих»,
 * формат имени, выбор свободного имени и разбор BACKUP_KEEP. Боевой прогон
 * скрипта (копия, проверка, восстановление) — в tests/server/db-backup-restore.test.ts.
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

  it("ординал коллизии остаётся разборным и упорядоченным", () => {
    // Две копии в одну секунду получают суффикс -002: если фильтр ротации его не
    // узнаёт, копия осиротеет — будет лежать вечно и не участвовать в keep.
    const date = new Date(2026, 10, 14, 9, 5, 3)
    const names = [1, 2, 3, 10].map((ordinal) => backupFileName(date, ordinal))
    expect(names.map((n) => BACKUP_NAME_RE.test(n))).toEqual([true, true, true, true])
    // Разрядность суффикса стабильна: -002 < -003 < -010, иначе ротация начала бы
    // удалять свежие копии внутри одной секунды.
    expect(names.slice(1).sort()).toEqual([names[1], names[2], names[3]])
    // Граница свойства: «.» лексикографически больше «-», поэтому базовое имя
    // секунды стоит ПОСЛЕ своих ординалов. Внутри одной секунды порядок копий для
    // ротации не важен (они соответствуют одному моменту времени), а вот порядок
    // между разными секундами — строгий, см. проверку выше.
    expect([...names].sort()).toEqual([names[1], names[2], names[3], names[0]])
    expect(selectBackupsToDelete(names, 2)).toEqual([names[2], names[1]])
    // Чужие файлы ротация не трогает: ни временный, ни «не копия».
    expect(BACKUP_NAME_RE.test("corvid-20261114-090503.db.tmp-4242")).toBe(false)
    expect(BACKUP_NAME_RE.test("не-бэкап.txt")).toBe(false)
  })
})

describe("firstFreeBackupName", () => {
  const date = new Date(2026, 11, 7, 14, 3, 20)

  it("пустая папка — базовое имя", () => {
    expect(firstFreeBackupName([], date)).toBe("corvid-20261207-140320.db")
  })

  it("занятое имя получает следующий ординал, а не перезапись", () => {
    const base = "corvid-20261207-140320.db"
    expect(firstFreeBackupName([base], date)).toBe("corvid-20261207-140320-002.db")
    expect(firstFreeBackupName([base, `${base.replace(".db", "")}-002.db`], date)).toBe(
      "corvid-20261207-140320-003.db",
    )
  })

  it("следующая секунда не тратит ординал", () => {
    // Ротация сортирует имена лексикографически: имени из новой секунды не нужно
    // продолжение серии предыдущей, иначе свежая копия встала бы «старше» старой.
    const prev = "corvid-20261207-140320-002.db"
    expect(firstFreeBackupName([prev], new Date(2026, 11, 7, 14, 3, 21))).toBe(
      "corvid-20261207-140321.db",
    )
  })
})

describe("parseKeep", () => {
  it("переменная не задана — дефолт", () => {
    expect(parseKeep(undefined)).toBe(10)
  })

  it("целое ≥ 1 принимается, пробелы не ломают разбор", () => {
    expect(parseKeep("3")).toBe(3)
    expect(parseKeep(" 5 ")).toBe(5)
    expect(parseKeep(1)).toBe(1)
  })

  it("0, отрицательные, дробные и мусор отклоняются до любых удалений", () => {
    // Прежний `parseInt(x) || DEFAULT` давал на "-1" само число −1, и ротация
    // стирала все копии вместе со свежей; на "0" молча возвращал 10.
    for (const raw of ["0", "-1", "abc", "2.5", "", " ", "1e3", "Infinity"]) {
      expect(() => parseKeep(raw), `BACKUP_KEEP=${JSON.stringify(raw)} принят`).toThrow(/BACKUP_KEEP/)
    }
  })

  it("в сообщении есть ответ на «что случилось с копиями»", () => {
    expect(() => parseKeep("-1")).toThrow(/не тронуты/)
  })
})

describe("parseRestoreArgs (волна A)", () => {
  it("путь обязателен, согласие — только явный флаг", () => {
    expect(() => parseRestoreArgs([])).toThrow(/использование/)
    expect(() => parseRestoreArgs(["a.db", "b.db"])).toThrow(/использование/)
    expect(() => parseRestoreArgs(["a.db", "--yes"])).toThrow(/использование/)
    expect(parseRestoreArgs(["backups/x.db"])).toEqual({ backup: "backups/x.db", force: false })
    expect(parseRestoreArgs(["--force", "backups/x.db"])).toEqual({
      backup: "backups/x.db",
      force: true,
    })
  })
})

describe("diffSnapshot (сверка копии со снапшотом)", () => {
  const base = [
    { table: "Company", rows: 3 },
    { table: "Deal", rows: 12 },
  ]

  it("совпадает по составу и числу строк — расхождений нет", () => {
    expect(diffSnapshot(base, [...base])).toEqual([])
    expect(diffSnapshot(base, [...base].reverse())).toEqual([])
  })

  it("потерянная строка называется по таблице, а не молчит", () => {
    // Тот самый дефект: в копии на одну компанию меньше. Формулировка обязана
    // называть число — иначе оператор читает «что-то не так» вместо диагноза.
    expect(diffSnapshot(base, [{ table: "Company", rows: 2 }, { table: "Deal", rows: 12 }])).toEqual([
      "в Company: 2 строк вместо 3",
    ])
  })

  it("пропавшая и лишняя таблица различаются", () => {
    expect(diffSnapshot(base, [{ table: "Deal", rows: 12 }])).toEqual(["пропала таблица Company"])
    expect(diffSnapshot(base, [...base, { table: "AuditLog", rows: 4 }])).toEqual([
      "лишняя таблица AuditLog",
    ])
  })

  it("пустая база не считается успешной сверкой сама по себе", () => {
    // Пустой baseline + непустой copy = лишние таблицы; пустой + пустой = пусто,
    // и это честно: сравнивать нечего.
    expect(diffSnapshot([], base)).toEqual(["лишняя таблица Company", "лишняя таблица Deal"])
    expect(diffSnapshot([], [])).toEqual([])
  })
})

describe("scripts/db-backup.mjs не возвращается к опасным примитивам", () => {
  // Докблок намеренно называет прежнюю форму (PRAGMA wal_checkpoint + копирование
  // файла), поэтому гейт читает код, а не комментарии: иначе он краснел бы на
  // собственном объяснении дефекта.
  const source = readFileSync("scripts/db-backup.mjs", "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")

  it("копирование живого файла и ручной чекпоинт отсутствуют", () => {
    // Анти-регрессия волны A: `copyFileSync` по основному файлу + `wal_checkpoint`
    // и были причиной тихой потери закоммиченных строк. Возврат любого из них —
    // красный тест, а не комментарий в README.
    expect(source).not.toMatch(/copyFileSync/)
    expect(source).not.toMatch(/wal_checkpoint/)
    expect(source).toMatch(/\.backup\(/)
  })
})
