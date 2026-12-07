import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { execSync, spawnSync } from "node:child_process"
import Database from "better-sqlite3"
import fs from "node:fs"
import path from "node:path"

/**
 * Волна A: «резервная копия» обязана содержать всё закоммиченное, а
 * восстановление — ставить это на место. Прежняя форма скрипта
 * (`wal_checkpoint(TRUNCATE)` + `copyFileSync`) теряла закоммиченные
 * транзакции при живом читателе, но завершалась нулевым кодом: читатель держит
 * старый снимок, checkpoint возвращает busy и оставляет кадры в wal, а
 * копирование основного файла выглядит успехом. 07.12.2026 та же форма на
 * временной базе: 3 закоммиченные компании в источнике → 1 в копии, exit 0,
 * `quick_check` = ok; в нынешнем виде та же мутация читается как «в Company: 1
 * строк вместо 3 — бэкап НЕ создан».
 *
 * Проверки гоняют НАСТОЯЩИЙ скрипт отдельным процессом (тот же вход, что у
 * оператора: `DATABASE_URL`, `BACKUP_DIR`, `BACKUP_KEEP`) и на НАСТОЯЩЕЙ схеме:
 * база поднята `prisma migrate deploy`, строки — реальные Company. Отдельный
 * файл БД, а не test.db: живой читатель и подмена файла на месте иначе задели
 * бы соседние файлы прогона (`fileParallelism: false`, таблицы общие).
 *
 * Мутационная матрица волны A (по одной строке боевого скрипта за прогон,
 * 07.12.2026): возврат к `copyFileSync` (M1) красит 6 проверок, перезапись имени
 * в одну секунду (M2) — 3, слабый разбор `BACKUP_KEEP` (M3) — 4, отсутствие
 * `journal_mode = DELETE` (M4) — 3, согласие (M5), предвосстановительная копия
 * (M7) и проверка журнала миграций (M8) — по 1; чистка сайдкаров цели (M6)
 * краснеет только здесь, на осиротевшем wal.
 */

const ROOT = process.cwd()
const DB_PATH = path.join(ROOT, "backup-restore-drift.db")
const DB_URL = `file:${DB_PATH}`
const BACKUP_DIR = path.join(ROOT, "backups", "db-drift")
const MARKER = path.join(BACKUP_DIR, "не-бэкап.txt")

type Run = { status: number; out: string }

function runScript(script: string, args: string[] = [], env: Record<string, string> = {}): Run {
  const res = spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    env: { ...process.env, DATABASE_URL: DB_URL, BACKUP_DIR, ...env },
  })
  return { status: res.status ?? -1, out: `${res.stdout ?? ""}${res.stderr ?? ""}` }
}

function runRestore(backup: string, args: string[] = []): Run {
  return runScript("scripts/db-restore.mjs", [backup, ...args])
}

/** Компании-маркеры: по ним сверяем источник, копию и восстановленную базу. */
function companies(dbPath: string): string[] {
  const db = new Database(dbPath)
  try {
    return (
      db
        .prepare("SELECT name FROM Company WHERE name LIKE 'drift-%' ORDER BY name")
        .all() as { name: string }[]
    ).map((r) => r.name)
  } finally {
    db.close()
  }
}

function insertCompany(db: Database.Database, name: string) {
  const now = new Date().toISOString()
  db.prepare("INSERT INTO Company (id, name, createdAt, updatedAt) VALUES (?, ?, ?, ?)").run(
    `cuid_${name}`,
    name,
    now,
    now,
  )
}

function dirEntries(): string[] {
  if (!fs.existsSync(BACKUP_DIR)) return []
  return fs.readdirSync(BACKUP_DIR).sort()
}

function copies(): string[] {
  return dirEntries().filter((f) => /^corvid-.*\.db$/.test(f))
}

let reader: Database.Database | null = null

beforeAll(() => {
  fs.rmSync(DB_PATH, { force: true })
  for (const suffix of ["-wal", "-shm", "-journal"]) fs.rmSync(DB_PATH + suffix, { force: true })
  fs.rmSync(BACKUP_DIR, { recursive: true, force: true })
  execSync("npx prisma migrate deploy", {
    stdio: "pipe",
    env: { ...process.env, DATABASE_URL: DB_URL },
  })
  const setup = new Database(DB_PATH)
  // WAL — ради него и существовал checkpoint: src/lib/prisma.ts выставляет его
  // при загрузке приложения, бэкап обязан работать в том же режиме.
  setup.pragma("journal_mode = WAL")
  insertCompany(setup, "drift-01-base")
  setup.close()
  fs.mkdirSync(BACKUP_DIR, { recursive: true })
  // Файл, не похожий на бэкап: ротация не имеет права трогать чужое.
  fs.writeFileSync(MARKER, "keep")
}, 180_000)

afterAll(() => {
  try {
    reader?.close()
  } catch {
    // уже закрыт
  }
  reader = null
  fs.rmSync(DB_PATH, { force: true })
  for (const suffix of ["-wal", "-shm", "-journal"]) fs.rmSync(DB_PATH + suffix, { force: true })
  fs.rmSync(BACKUP_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe("db:backup — полнота копии (волна A)", () => {
  it("копия содержит все закоммиченные строки, пока читатель держит старый снимок", () => {
    // Тот самый конкурент, который ломал прежнюю форму: открытая транзакция
    // чтения не даёт слить wal в основной файл.
    reader = new Database(DB_PATH)
    reader.exec("begin")
    expect((reader.prepare("SELECT COUNT(*) c FROM Company").get() as { c: number }).c).toBe(1)

    const writer = new Database(DB_PATH, { timeout: 5000 })
    insertCompany(writer, "drift-02-committed-under-reader")
    insertCompany(writer, "drift-03-committed-under-reader")
    writer.close()

    const run = runScript("scripts/db-backup.mjs")
    expect(run.status, `бэкап упал: ${run.out}`).toBe(0)

    // Сначала — что в backups/ ровно один самодостаточный файл (открытие копии
    // ниже не должно оставить сайдкаров, поэтому список снимается до него).
    expect(copies(), `копий не ровно одна: ${dirEntries().join(", ")}`).toHaveLength(1)
    expect(
      dirEntries().filter((f) => !copies().includes(f) && f !== path.basename(MARKER)),
      `после прогона в backups/ мусор: ${dirEntries().join(", ")}`,
    ).toEqual([])

    const copy = path.join(BACKUP_DIR, copies()[0])
    expect(companies(copy), "копия потеряла закоммиченные компании").toEqual([
      "drift-01-base",
      "drift-02-committed-under-reader",
      "drift-03-committed-under-reader",
    ])

    const check = new Database(copy, { readonly: true, fileMustExist: true })
    try {
      expect(check.pragma("quick_check", { simple: true })).toBe("ok")
    } finally {
      check.close()
    }
    expect(dirEntries().filter((f) => /-(wal|shm)$/.test(f)), "рядом с копией есть wal/shm").toEqual([])

    reader.exec("commit")
    reader.close()
    reader = null
  })

  it("два снапшота подряд не перезаписывают друг друга", () => {
    // Разница в одну секунду между запусками — то окно, в котором прежняя форма
    // писала в одно и то же имя.
    const before = copies().length
    const first = runScript("scripts/db-backup.mjs")
    expect(first.status, `бэкап упал: ${first.out}`).toBe(0)
    const second = runScript("scripts/db-backup.mjs")
    expect(second.status, `второй бэкап упал: ${second.out}`).toBe(0)
    expect(copies().length, `копий после двух запусков: ${copies().join(", ")}`).toBe(before + 2)
    for (const f of copies()) {
      expect(companies(path.join(BACKUP_DIR, f)), `${f} не полная`).toHaveLength(3)
    }
  })
})

describe("db:backup — отказ на испорченном входе", () => {
  it("BACKUP_KEEP меньше 1 отклоняется ДО любых удалений", () => {
    const keeper = path.join(BACKUP_DIR, "corvid-20200101-000000.db")
    fs.writeFileSync(keeper, "предыдущая копия")
    const run = runScript("scripts/db-backup.mjs", [], { BACKUP_KEEP: "-1" })
    expect(run.status, "отрицательный BACKUP_KEEP принят").not.toBe(0)
    expect(fs.existsSync(MARKER), "чужой файл тронут").toBe(true)
    expect(fs.existsSync(keeper), `отрицательный лимит стёр старые копии: ${run.out}`).toBe(true)
    expect(run.out).toMatch(/BACKUP_KEEP/)
    fs.rmSync(keeper)
  })

  it("некорректный BACKUP_KEEP не трактуется молча как «по умолчанию»", () => {
    for (const value of ["0", "abc", "2.5", ""]) {
      const run = runScript("scripts/db-backup.mjs", [], { BACKUP_KEEP: value })
      expect(run.status, `BACKUP_KEEP=${JSON.stringify(value)} принят без ошибки`).not.toBe(0)
      expect(run.out, `нет объяснения для ${JSON.stringify(value)}`).toMatch(/BACKUP_KEEP/)
    }
  })

  it("битая база даёт русское объяснение и не создаёт копии", () => {
    const broken = path.join(ROOT, "backup-restore-broken.db")
    fs.writeFileSync(broken, "это не база sqlite, а текст")
    const before = copies()
    const run = spawnSync(process.execPath, ["scripts/db-backup.mjs"], {
      encoding: "utf8",
      env: { ...process.env, DATABASE_URL: `file:${broken}`, BACKUP_DIR },
    })
    const out = `${run.stdout ?? ""}${run.stderr ?? ""}`
    fs.rmSync(broken)
    expect(run.status ?? -1, "битая база прошла как успех").not.toBe(0)
    expect(out, `нет человекочитаемой ошибки: ${out}`).toMatch(/не читается|не является базой/)
    expect(out, "скрипт упал необработанным exception").not.toMatch(/SqliteError|node:internal/)
    expect(copies(), "при сбое в backups/ появилась копия").toEqual(before)
  })
})

describe("db:backup — ротация", () => {
  it("хранит keep свежих копий, не трогает чужие файлы и всегда оставляет новую", () => {
    // Копии от предыдущих проверок накопились — убираем, чтобы «осталось ровно
    // две» означало именно ротацию, а не историю файла.
    for (const f of copies()) fs.unlinkSync(path.join(BACKUP_DIR, f))
    const stale = [
      "corvid-20200101-000000.db",
      "corvid-20200102-000000.db",
      "corvid-20200103-000000.db",
    ]
    for (const f of stale) fs.writeFileSync(path.join(BACKUP_DIR, f), "stale")
    const run = runScript("scripts/db-backup.mjs", [], { BACKUP_KEEP: "2" })
    expect(run.status, `бэкап упал: ${run.out}`).toBe(0)
    const after = copies()
    expect(after.length, `ротация оставила не 2: ${after.join(",")}`).toBe(2)
    // Удаляются самые старые из четырёх, свежая (та, что только что создана) — остаётся.
    const fresh = after.filter((f) => !stale.includes(f))
    expect(fresh, "свежая копия удалена ротацией").toHaveLength(1)
    expect(after).toContain("corvid-20200103-000000.db")
    expect(after).not.toContain("corvid-20200101-000000.db")
    expect(after).not.toContain("corvid-20200102-000000.db")
    expect(fs.existsSync(MARKER), "ротация удалила чужой файл").toBe(true)
  })
})

describe("db:restore — возврат из проверенной копии (волна A)", () => {
  function newestCopy(): string | null {
    const list = copies()
    return list.length ? path.join(BACKUP_DIR, list[list.length - 1]) : null
  }

  it("восстановление возвращает состояние снапшота и остаётся обратимым", () => {
    const before = companies(DB_PATH)
    expect(before.length, "нет данных для снапшота").toBeGreaterThan(0)
    const run = runScript("scripts/db-backup.mjs", [], { BACKUP_KEEP: "20" })
    expect(run.status, `бэкап упал: ${run.out}`).toBe(0)
    const backup = newestCopy()
    expect(backup, "копия не создана").not.toBeNull()

    // То, чего в снапшоте быть не должно.
    const writer = new Database(DB_PATH, { timeout: 5000 })
    insertCompany(writer, "drift-99-after-backup")
    writer.close()
    expect(companies(DB_PATH)).toContain("drift-99-after-backup")

    const countBefore = copies().length
    const restore = runRestore(backup!, ["--force"])
    expect(restore.status, `восстановление упало: ${restore.out}`).toBe(0)
    expect(companies(DB_PATH), "снапшот не вернулся на место").toEqual(before)

    // Обратимость: восстановление сначала резервирует то, что было перед ним.
    expect(copies().length, "предвосстановительная копия не создана").toBeGreaterThan(countBefore)

    // Журнал миграций цел: приложение на восстановленной базе поднимается.
    // execSync, а не spawnSync("npx"): на Windows npx — это .cmd без shell.
    let status: { code: number; out: string }
    try {
      status = {
        code: 0,
        out: execSync("npx prisma migrate status", {
          encoding: "utf8",
          stdio: "pipe",
          env: { ...process.env, DATABASE_URL: DB_URL },
        }),
      }
    } catch (error) {
      const failure = error as { status?: number; stdout?: string; stderr?: string }
      status = {
        code: failure.status ?? -1,
        out: `${failure.stdout ?? ""}${failure.stderr ?? ""}`,
      }
    }
    expect(status.code, `migrate status: ${status.out}`).toBe(0)
    expect(status.out).toMatch(/up to date/)
  })

  it("wal/shm целевой базы не домешиваются в восстановленный файл", () => {
    const backup = newestCopy()
    expect(backup, "нет копии из предыдущей проверки").not.toBeNull()
    const expected = companies(backup!)
    // Оставленный приложением wal рядом с целью: без его удаления SQLite
    // домешает старые кадры в восстановленный файл.
    fs.writeFileSync(DB_PATH + "-wal", "старые кадры")
    fs.writeFileSync(DB_PATH + "-shm", "старый индекс")
    const restore = runRestore(backup!, ["--force"])
    expect(restore.status, `восстановление упало: ${restore.out}`).toBe(0)
    expect(fs.existsSync(DB_PATH + "-wal"), "wal цели пережил восстановление").toBe(false)
    expect(fs.existsSync(DB_PATH + "-shm"), "shm цели пережил восстановление").toBe(false)
    expect(companies(DB_PATH), "восстановленная база читается иначе, чем копия").toEqual(expected)
  })

  it("осиротевший wal от удалённой цели не воскрешает удалённые строки", () => {
    // Класс тише предыдущего: оператор удалил основной файл, а wal остался.
    // Цель отсутствует → согласие и захват не нужны, и именно тогда прежняя
    // форма (`rmSync(target)`) оставляла сайдкары: SQLite поднимал из wal
    // удалённую строку уже ПОСЛЕ подмены копии. Прогон мутации M6 (07.12.2026):
    // в восстановленной цели появлялась `drift-97-orphan-wal`, которой в копии нет.
    const backupRun = runScript("scripts/db-backup.mjs", [], { BACKUP_KEEP: "20" })
    expect(backupRun.status, `бэкап упал: ${backupRun.out}`).toBe(0)
    const backup = newestCopy()
    expect(backup, "копия не создана").not.toBeNull()
    const expected = companies(backup!)

    // Писатель, ушедший без close(): committed-кадр остаётся в wal живым.
    const ghost = "drift-97-orphan-wal"
    const child = spawnSync(
      process.execPath,
      [
        "-e",
        `import("better-sqlite3").then(async (m) => {
          const db = new m.default(${JSON.stringify(DB_PATH)})
          db.pragma("journal_mode = WAL")
          const now = new Date().toISOString()
          db.prepare("INSERT INTO Company (id, name, createdAt, updatedAt) VALUES (?, ?, ?, ?)")
            .run("cuid_${ghost}", ${JSON.stringify(ghost)}, now, now)
          process.exit(0)
        })`,
      ],
      { encoding: "utf8" },
    )
    expect(child.status, `писатель упал: ${child.stderr}`).toBe(0)
    expect(fs.existsSync(DB_PATH + "-wal"), "wal не пережил уход писателя").toBe(true)

    fs.rmSync(DB_PATH)
    const restore = runRestore(backup!)
    expect(restore.status, `восстановление упало: ${restore.out}`).toBe(0)
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      expect(fs.existsSync(DB_PATH + suffix), `${suffix} пережил восстановление`).toBe(false)
    }
    expect(companies(DB_PATH), `осиротевший wal воскресил строки: ${companies(DB_PATH).join(",")}`).toEqual(
      expected,
    )
  })

  it("без явного согласия живая база не перезаписывается", () => {
    const backup = newestCopy()
    expect(backup, "нет копии из предыдущей проверки").not.toBeNull()
    const bytesBefore = fs.readFileSync(DB_PATH)
    const run = runRestore(backup!)
    expect(run.status, "восстановление без согласия перезаписало базу").not.toBe(0)
    expect(run.out).toMatch(/--force/)
    expect(fs.readFileSync(DB_PATH).equals(bytesBefore), "байты цели изменились").toBe(true)
  })

  it("битый или неполный вход оставляет цель нетронутой", () => {
    const backup = newestCopy()
    expect(backup, "нет копии из предыдущей проверки").not.toBeNull()
    const bytesBefore = fs.readFileSync(DB_PATH)

    const shadow = backup! + "-shadow.db"
    fs.copyFileSync(backup!, shadow)
    fs.writeFileSync(shadow + "-wal", "не самодостаточный набор")
    const notSelfContained = runRestore(shadow, ["--force"])
    expect(notSelfContained.status, "принят вход с чужим wal").not.toBe(0)
    expect(notSelfContained.out).toMatch(/wal|самодостат/)
    expect(fs.readFileSync(DB_PATH).equals(bytesBefore), "цель изменилась от неполного входа").toBe(true)
    fs.rmSync(shadow)
    fs.rmSync(shadow + "-wal")

    const garbage = path.join(ROOT, "backup-restore-garbage.db")
    fs.writeFileSync(garbage, "это не база")
    const bad = runRestore(garbage, ["--force"])
    fs.rmSync(garbage)
    expect(bad.status, "мусорный файл прошёл проверку").not.toBe(0)
    expect(bad.out).toMatch(/не читается|не является базой/)
    expect(fs.readFileSync(DB_PATH).equals(bytesBefore), "мусорный вход изменил цель").toBe(true)

    const missing = runRestore(path.join(BACKUP_DIR, "corvid-нет-такого.db"), ["--force"])
    expect(missing.status, "несуществующая копия прошла").not.toBe(0)
    expect(missing.out).toMatch(/не найдена|нет такого файла/)
    expect(fs.readFileSync(DB_PATH).equals(bytesBefore), "цель изменилась без входа").toBe(true)

    const noArgs = runScript("scripts/db-restore.mjs")
    expect(noArgs.status, "restore без аргумента принял решение сам").not.toBe(0)
    expect(noArgs.out).toMatch(/использован|usage|аргумент/i)
  })

  it("валидная, но чужая база не принимается", () => {
    // Отдельный класс: файл — корректная SQLite, но не база Corvid. Молча
    // восстановить её поверх рабочей CRM — значит потерять схему приложения.
    const foreign = path.join(ROOT, "backup-restore-foreign.db")
    const db = new Database(foreign)
    db.exec("create table whatever (a text)")
    db.prepare("insert into whatever values ('x')").run()
    db.close()

    const bytesBefore = fs.readFileSync(DB_PATH)
    const run = runRestore(foreign, ["--force"])
    fs.rmSync(foreign, { force: true })
    expect(run.status, "restore принял чужую базу").not.toBe(0)
    expect(run.out).toMatch(/_prisma_migrations/)
    expect(fs.readFileSync(DB_PATH).equals(bytesBefore), "чужой вход изменил цель").toBe(true)
  })
})
