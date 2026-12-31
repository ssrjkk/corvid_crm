import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { createBackup, decryptFile, isEncryptedFile, selectBackupsToDelete } from "../../scripts/db-backup.mjs"
import { restoreBackup } from "../../scripts/db-restore.mjs"
import { acquireDatabaseLease } from "../../scripts/db-access-lock.mjs"
import { pathToFileURL } from "node:url"
import { execSync, spawnSync } from "node:child_process"
import Database from "better-sqlite3"
import fs from "node:fs"
import path from "node:path"

const ROOT = process.cwd()
const DB_PATH = path.join(ROOT, "backup-restore-drift.db")
const DB_URL = `file:${DB_PATH}`
const BACKUP_DIR = path.join(ROOT, "backups", "db-drift")
const MARKER = path.join(BACKUP_DIR, "не-бэкап.txt")
/** Ключ владельца в тестах: CLI требует его всегда, поэтому он в env по умолчанию. */
const BACKUP_KEY = "drill-key-0123456789-abcdefghijklmnop"

type Run = { status: number; out: string }

function runScript(script: string, args: string[] = [], env: Record<string, string> = {}): Run {
  const res = spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    env: { ...process.env, DATABASE_URL: DB_URL, BACKUP_DIR, BACKUP_KEY, ...env },
  })
  return { status: res.status ?? -1, out: `${res.stdout ?? ""}${res.stderr ?? ""}` }
}

function runRestore(backup: string, args: string[] = [], env: Record<string, string> = {}): Run {
  return runScript("scripts/db-restore.mjs", [backup, ...args], env)
}

/** Компании-маркеры: по ним сверяем источник, копию и восстановленную базу. */
function companyNames(db: Database.Database): string[] {
  return (
    db
      .prepare("SELECT name FROM Company WHERE name LIKE 'drift-%' ORDER BY name")
      .all() as { name: string }[]
  ).map((r) => r.name)
}

function companies(dbPath: string): string[] {
  const db = new Database(dbPath)
  try {
    return companyNames(db)
  } finally {
    db.close()
  }
}

/**
 * Копия на диске теперь шифртекст: открывать её как SQLite можно только после
 * расшифровки тем же ключом, что у CLI. Цель восстановления остаётся открытой
 * базой, поэтому `companies(DB_PATH)` работает как раньше.
 */
async function withSnapshot<T>(dbPath: string, run: (db: Database.Database) => T): Promise<T> {
  if (!isEncryptedFile(dbPath)) {
    const db = new Database(dbPath)
    try {
      return run(db)
    } finally {
      db.close()
    }
  }
  const temp = `${dbPath}.decrypted-${process.pid}`
  await decryptFile(dbPath, temp, BACKUP_KEY)
  const db = new Database(temp)
  try {
    return run(db)
  } finally {
    db.close()
    fs.rmSync(temp, { force: true })
  }
}

async function snapshotCompanies(dbPath: string): Promise<string[]> {
  return withSnapshot(dbPath, companyNames)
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
  return dirEntries().filter((f) => /^corvid-.*\.db(\.enc)?$/.test(f))
}

let reader: Database.Database | null = null

beforeAll(() => {
  fs.rmSync(DB_PATH, { force: true })
  for (const suffix of ["-wal", "-shm", "-journal"]) fs.rmSync(DB_PATH + suffix, { force: true })
  fs.rmSync(BACKUP_DIR, { recursive: true, force: true })
  // Open without truncating. Prisma on Windows needs an existing SQLite file.
  fs.closeSync(fs.openSync(DB_PATH, "a"))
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
  for (const file of [DB_PATH + ".access.db", BACKUP_DIR + ".rotation.access.db"]) {
    for (const suffix of ["", "-journal", "-wal", "-shm"]) fs.rmSync(file + suffix, { force: true })
  }
})

describe("db:backup — полнота копии (волна A)", () => {
  it("копия содержит все закоммиченные строки, пока читатель держит старый снимок", async () => {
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
    expect(await snapshotCompanies(copy), "копия потеряла закоммиченные компании").toEqual([
      "drift-01-base",
      "drift-02-committed-under-reader",
      "drift-03-committed-under-reader",
    ])

    expect(await withSnapshot(copy, (db) => db.pragma("quick_check", { simple: true }))).toBe("ok")
    expect(dirEntries().filter((f) => /-(wal|shm)$/.test(f)), "рядом с копией есть wal/shm").toEqual([])

    reader.exec("commit")
    reader.close()
    reader = null
  })

  it("два снапшота подряд не перезаписывают друг друга", async () => {
    // Разница в одну секунду между запусками — то окно, в котором прежняя форма
    // писала в одно и то же имя.
    const before = copies().length
    const first = runScript("scripts/db-backup.mjs")
    expect(first.status, `бэкап упал: ${first.out}`).toBe(0)
    const second = runScript("scripts/db-backup.mjs")
    expect(second.status, `второй бэкап упал: ${second.out}`).toBe(0)
    expect(copies().length, `копий после двух запусков: ${copies().join(", ")}`).toBe(before + 2)
    for (const f of copies()) {
      expect(await snapshotCompanies(path.join(BACKUP_DIR, f)), `${f} не полная`).toHaveLength(3)
    }
  })
})

describe("db:backup — отказ на испорченном входе", () => {
  it("BACKUP_KEEP меньше 1 отклоняется ДО любых удалений", async () => {
    const keeper = path.join(BACKUP_DIR, "corvid-20200101-000000.db")
    fs.writeFileSync(keeper, "предыдущая копия")
    const run = runScript("scripts/db-backup.mjs", [], { BACKUP_KEEP: "-1" })
    expect(run.status, "отрицательный BACKUP_KEEP принят").not.toBe(0)
    expect(fs.existsSync(MARKER), "чужой файл тронут").toBe(true)
    expect(fs.existsSync(keeper), `отрицательный лимит стёр старые копии: ${run.out}`).toBe(true)
    expect(run.out).toMatch(/BACKUP_KEEP/)
    fs.rmSync(keeper)
  })

  it("некорректный BACKUP_KEEP не трактуется молча как «по умолчанию»", async () => {
    for (const value of ["0", "abc", "2.5", ""]) {
      const run = runScript("scripts/db-backup.mjs", [], { BACKUP_KEEP: value })
      expect(run.status, `BACKUP_KEEP=${JSON.stringify(value)} принят без ошибки`).not.toBe(0)
      expect(run.out, `нет объяснения для ${JSON.stringify(value)}`).toMatch(/BACKUP_KEEP/)
    }
  })

  it("битая база даёт русское объяснение и не создаёт копии", async () => {
    const broken = path.join(ROOT, "backup-restore-broken.db")
    fs.writeFileSync(broken, "это не база sqlite, а текст")
    const before = copies()
    const run = spawnSync(process.execPath, ["scripts/db-backup.mjs"], {
      encoding: "utf8",
      env: { ...process.env, DATABASE_URL: `file:${broken}`, BACKUP_DIR, BACKUP_KEY },
    })
    const out = `${run.stdout ?? ""}${run.stderr ?? ""}`
    // Скрипт успевает взять лизинг на `<путь>.access.db` — убирать и его,
    // иначе каждая проверка оставляет в корне лишний файл.
    for (const suffix of ["", "-wal", "-shm", "-journal", ".access.db", ".access.db-wal", ".access.db-shm"]) {
      fs.rmSync(broken + suffix, { force: true })
    }
    expect(run.status ?? -1, "битая база прошла как успех").not.toBe(0)
    expect(out, `нет человекочитаемой ошибки: ${out}`).toMatch(/не читается|не является базой/)
    expect(out, "скрипт упал необработанным exception").not.toMatch(/SqliteError|node:internal/)
    expect(copies(), "при сбое в backups/ появилась копия").toEqual(before)
  })
})

describe("db:backup — ротация", () => {
  it("хранит keep свежих копий, не трогает чужие файлы и всегда оставляет новую", async () => {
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

describe("db:backup — шифрование копий (P2.4)", () => {
  it("короткий ключ отклоняется, а копия CLI не открывается как SQLite", async () => {
    const before = copies()
    const short = runScript("scripts/db-backup.mjs", [], { BACKUP_KEY: "short" })
    expect(short.status, "короткий BACKUP_KEY принят").not.toBe(0)
    expect(short.out).toMatch(/BACKUP_KEY/)
    expect(copies(), "отказ с ключом всё равно создал копию").toEqual(before)

    const ok = runScript("scripts/db-backup.mjs")
    expect(ok.status, `бэкап упал: ${ok.out}`).toBe(0)
    const fresh = copies().filter((f) => !before.includes(f))
    expect(fresh, `новая копия не одна: ${fresh.join(", ")}`).toHaveLength(1)
    expect(fresh[0]).toMatch(/\.db\.enc$/)
    const file = path.join(BACKUP_DIR, fresh[0])
    expect(isEncryptedFile(file), "копия не в формате шифрования").toBe(true)
    // Открытый SQLite начинается с «SQLite format 3».
    expect(fs.readFileSync(file).subarray(0, 16).toString("latin1")).not.toContain("SQLite format 3")
  })

  it("неверный ключ не трогает цель, верный восстанавливает и шифрует страховку", async () => {
    const encrypted = copies().filter((f) => f.endsWith(".enc")).sort()
    expect(encrypted.length, "нет зашифрованной копии").toBeGreaterThan(0)
    const backup = path.join(BACKUP_DIR, encrypted[encrypted.length - 1])
    const bytesBefore = fs.readFileSync(DB_PATH)

    const wrong = runRestore(backup, ["--force"], {
      BACKUP_KEY: "wrong-key-0123456789-abcdefghijklmnop",
    })
    expect(wrong.status, "неверный ключ прошёл").not.toBe(0)
    expect(wrong.out).toMatch(/BACKUP_KEY|расшифровать/)
    expect(fs.readFileSync(DB_PATH).equals(bytesBefore), "цель изменена отказом").toBe(true)

    const right = runRestore(backup, ["--force"])
    expect(right.status, `восстановление упало: ${right.out}`).toBe(0)
    const safety = right.out.match(/прежнее состояние: (.+)/)?.[1]?.trim()
    expect(safety, "страховочная копия не названа").toBeTruthy()
    expect(isEncryptedFile(safety!), "страховка перед восстановлением не зашифрована").toBe(true)
  })
})

describe("db:restore — возврат из проверенной копии (волна A)", () => {
  function newestCopy(): string | null {
    const list = copies()
    return list.length ? path.join(BACKUP_DIR, list[list.length - 1]) : null
  }

  it("восстановление возвращает состояние снапшота и остаётся обратимым", async () => {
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

  it("wal/shm целевой базы не домешиваются в восстановленный файл", async () => {
    const backup = newestCopy()
    expect(backup, "нет копии из предыдущей проверки").not.toBeNull()
    const expected = await snapshotCompanies(backup!)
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

  it("осиротевший wal от удалённой цели не воскрешает удалённые строки", async () => {
    // Класс тише предыдущего: оператор удалил основной файл, а wal остался.
    // Цель отсутствует → согласие и захват не нужны, и именно тогда прежняя
    // форма (`rmSync(target)`) оставляла сайдкары: SQLite поднимал из wal
    // удалённую строку уже ПОСЛЕ подмены копии. Прогон мутации M6 (07.12.2026):
    // в восстановленной цели появлялась `drift-97-orphan-wal`, которой в копии нет.
    const backupRun = runScript("scripts/db-backup.mjs", [], { BACKUP_KEEP: "20" })
    expect(backupRun.status, `бэкап упал: ${backupRun.out}`).toBe(0)
    const backup = newestCopy()
    expect(backup, "копия не создана").not.toBeNull()
    const expected = await snapshotCompanies(backup!)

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

  it("без явного согласия живая база не перезаписывается", async () => {
    const backup = newestCopy()
    expect(backup, "нет копии из предыдущей проверки").not.toBeNull()
    const bytesBefore = fs.readFileSync(DB_PATH)
    const run = runRestore(backup!)
    expect(run.status, "восстановление без согласия перезаписало базу").not.toBe(0)
    expect(run.out).toMatch(/--force/)
    expect(fs.readFileSync(DB_PATH).equals(bytesBefore), "байты цели изменились").toBe(true)
  })

  it("битый или неполный вход оставляет цель нетронутой", async () => {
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

  it("валидная, но чужая база не принимается", async () => {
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

describe("сохранность при коллизиях и отказах", () => {
  async function fixture(run: (source: string, directory: string) => Promise<void>) {
    const directory = fs.mkdtempSync(path.join(BACKUP_DIR, "isolated-"))
    const source = path.join(directory, "source.db")
    fs.copyFileSync(DB_PATH, source)
    try {
      await run(source, directory)
    } finally {
      vi.restoreAllMocks()
      fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  }

  it("ротация одной секунды оставляет последний снимок с новыми данными", async () => {
    await fixture(async (source, directory) => {
      const now = new Date(2026, 11, 7, 12, 0, 0)
      const options = { dbPath: source, backupDir: directory, now }
      const first = await createBackup(options)
      const writer = new Database(source)
      insertCompany(writer, "drift-newest-same-second")
      writer.close()
      const second = await createBackup(options)
      const names = [path.basename(first.target), path.basename(second.target)]
      for (const name of selectBackupsToDelete(names, 1)) fs.unlinkSync(path.join(directory, name))
      expect(fs.existsSync(second.target)).toBe(true)
      expect(companies(second.target)).toContain("drift-newest-same-second")
      const third = await createBackup(options)
      expect(path.basename(third.target)).toMatch(/-003\.db$/)
    })
  })

  it("параллельные вызовы в одном процессе публикуют разные полные копии", async () => {
    await fixture(async (source, directory) => {
      const options = { dbPath: source, backupDir: directory, now: new Date(2026, 11, 7, 12) }
      const results = await Promise.all([createBackup(options), createBackup(options)])
      expect(new Set(results.map((r) => r.target)).size).toBe(2)
      for (const result of results) expect(companies(result.target)).toEqual(companies(source))
      expect(fs.readdirSync(directory).filter((name) => name.includes(".tmp-"))).toEqual([])
    })
  })

  it("коллизия между выбором имени и публикацией не перезаписывает чужую копию", async () => {
    await fixture(async (source, directory) => {
      const now = new Date(2026, 11, 7, 12)
      const destination = path.join(directory, "corvid-20261207-120000.db")
      const backupUrl = pathToFileURL(path.join(ROOT, "scripts/db-backup.mjs")).href
      const code = `
        import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
        const original = fs.readdirSync;
        let injected = false;
        fs.readdirSync = (...args) => {
          const names = original(...args);
          if (!injected && String(args[0]) === ${JSON.stringify(directory)}) {
            injected = true;
            fs.copyFileSync(${JSON.stringify(source)}, ${JSON.stringify(destination)});
          }
          return names;
        };
        syncBuiltinESMExports();
        const { createBackup } = await import(${JSON.stringify(backupUrl)});
        console.log(JSON.stringify(await createBackup({dbPath:${JSON.stringify(source)},backupDir:${JSON.stringify(directory)},now:new Date(${JSON.stringify(now.toISOString())})})));
      `
      const result = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" })
      expect(result.status, result.stderr).toBe(0)
      const published = JSON.parse(result.stdout)
      expect(published.target).not.toBe(destination)
      expect(fs.readdirSync(directory).filter((name) => /^corvid-.*\.db$/.test(name))).toHaveLength(2)
      expect(fs.readFileSync(destination)).toEqual(fs.readFileSync(source))
    })
  })

  it("ошибка проверки копии не оставляет временных файлов", async () => {
    await fixture(async (source, directory) => {
      const original = Database.prototype.pragma
      vi.spyOn(Database.prototype, "pragma").mockImplementation(function (this: Database.Database, ...args) {
        if (args[0] === "journal_mode = DELETE") throw new Error("verification fault")
        return original.apply(this, args)
      })
      await expect(createBackup({ dbPath: source, backupDir: directory })).rejects.toThrow("verification fault")
      expect(fs.readdirSync(directory).filter((name) => name.includes(".tmp-"))).toEqual([])
    })
  })

  it("чужой Prisma-файл с одноимённым журналом миграций отклоняется", async () => {
    await fixture(async (source, directory) => {
      const foreign = path.join(directory, "foreign.db")
      const db = new Database(foreign)
      db.exec("CREATE TABLE _prisma_migrations (migration_name TEXT, finished_at TEXT, rolled_back_at TEXT)")
      db.exec("INSERT INTO _prisma_migrations VALUES ('unrelated_init', '2026-01-01', NULL)")
      db.close()
      const before = fs.readFileSync(source)
      await expect(restoreBackup({ backup: foreign, target: source, backupDir: directory, force: true })).rejects.toThrow(/Corvid|миграци/)
      expect(fs.readFileSync(source)).toEqual(before)
    })
  })

  it("ошибка атомарной замены сохраняет исходную цель", async () => {
    await fixture(async (source, directory) => {
      const { target: backup } = await createBackup({ dbPath: source, backupDir: directory })
      const writer = new Database(source)
      insertCompany(writer, "drift-before-failed-restore")
      writer.close()
      const before = fs.readFileSync(source)
      const restoreUrl = pathToFileURL(path.join(ROOT, "scripts/db-restore.mjs")).href
      const code = `
        import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
        const rename = fs.renameSync;
        fs.renameSync = (from, to) => {
          if (String(from).includes('.restoring-')) throw new Error('rename fault');
          return rename(from, to);
        };
        syncBuiltinESMExports();
        const { restoreBackup } = await import(${JSON.stringify(restoreUrl)});
        await restoreBackup(${JSON.stringify({ backup, target: source, backupDir: directory, force: true })});
      `
      const result = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" })
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain("rename fault")
      expect(fs.existsSync(source), "исходная цель удалена до rename").toBe(true)
      expect(fs.readFileSync(source)).toEqual(before)
      expect(fs.readdirSync(directory).filter((name) => name.includes(".restoring-"))).toEqual([])
    })
  })

  it("отказ проверки после подмены откатывает прежнее состояние", async () => {
    await fixture(async (source, directory) => {
      const { target: backup } = await createBackup({ dbPath: source, backupDir: directory, key: BACKUP_KEY })
      const writer = new Database(source)
      insertCompany(writer, "drift-rollback-sentinel")
      writer.close()
      const expected = companies(source)
      const restoreUrl = pathToFileURL(path.join(ROOT, "scripts/db-restore.mjs")).href
      const code = `
        import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
        const rename = fs.renameSync;
        fs.renameSync = (from, to) => {
          rename(from, to);
          if (String(from).includes('.restoring-') && String(from).endsWith('snapshot.db')) fs.writeFileSync(to, 'corrupt');
        };
        syncBuiltinESMExports();
        const { restoreBackup } = await import(${JSON.stringify(restoreUrl)});
        await restoreBackup(${JSON.stringify({ backup, target: source, backupDir: directory, force: true, key: BACKUP_KEY })});
      `
      const result = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" })
      expect(result.status).not.toBe(0)
      expect(companies(source)).toEqual(expected)
    })
  })

  it("приложение удерживает запрет восстановления на всё время жизни соединения", async () => {
    await fixture(async (source, directory) => {
      const { target: backup } = await createBackup({ dbPath: source, backupDir: directory })
      const lease = acquireDatabaseLease(source)
      try {
        await expect(restoreBackup({ backup, target: source, backupDir: directory, force: true })).rejects.toThrow(/используется|остановите/)
        expect(() => acquireDatabaseLease(source, true)).toThrow(/используется/)
      } finally {
        lease.close()
      }
      const exclusive = acquireDatabaseLease(source, true)
      try {
        expect(() => acquireDatabaseLease(source)).toThrow(/восстановление/)
      } finally {
        exclusive.close()
      }
      await expect(restoreBackup({ backup, target: source, backupDir: directory, force: true })).resolves.toMatchObject({ target: source })

      // The encrypted restore yields during decoding, so an ordinary
      // application initialization can finish before the exclusive lease.
      const encrypted = await createBackup({ dbPath: source, backupDir: directory, key: BACKUP_KEY })
      const initialize = (target: string, name: string) => {
        const appLease = acquireDatabaseLease(target)
        try {
          fs.copyFileSync(source, target)
          const db = new Database(target)
          try { insertCompany(db, name) } finally { db.close() }
        } finally {
          appLease.close()
        }
      }
      const target = path.join(directory, "created-during-decode.db")
      const pending = restoreBackup({ backup: encrypted.target, target, backupDir: directory, key: BACKUP_KEY })
      initialize(target, "drift-created-during-decode")
      const originalBytes = fs.readFileSync(target)
      await expect(pending).rejects.toThrow(/--force/)
      expect(fs.readFileSync(target)).toEqual(originalBytes)
      expect(companies(target)).toContain("drift-created-during-decode")

      const forcedTarget = path.join(directory, "created-during-forced-decode.db")
      const forced = restoreBackup({
        backup: encrypted.target, target: forcedTarget, backupDir: directory, force: true, key: BACKUP_KEY,
      })
      initialize(forcedTarget, "drift-created-before-force")
      const result = await forced
      expect(result.safety).toBeTruthy()
      expect(await snapshotCompanies(result.safety!)).toContain("drift-created-before-force")
      expect(companies(forcedTarget)).toEqual(companies(source))

      const newTarget = path.join(directory, "new-target.db")
      await expect(restoreBackup({
        backup: encrypted.target, target: newTarget, backupDir: directory, key: BACKUP_KEY,
      })).resolves.toMatchObject({ target: newTarget, safety: null })
      expect(companies(newTarget)).toEqual(companies(source))
      const beforeSameFile = fs.readFileSync(source)
      await expect(restoreBackup({ backup: source, target: source, backupDir: directory, force: true })).rejects.toThrow()
      expect(fs.readFileSync(source)).toEqual(beforeSameFile)

    })
  })
})
