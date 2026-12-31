import Database from "better-sqlite3"
import { closeSync, constants, copyFileSync, createReadStream, existsSync, mkdtempSync, openSync, readSync, renameSync, rmSync, statSync } from "node:fs"
import { createHash } from "node:crypto"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { BACKUP_DIR, DB_PATH, backupKey, createBackup, decryptFile, diffSnapshot, isEncryptedFile, snapshotCounts } from "./db-backup.mjs"
import { acquireDatabaseLease } from "./db-access-lock.mjs"

class RestoreError extends Error {}
const USAGE = "использование: node scripts/db-restore.mjs <путь-к-копии.db> --force"
const SIDECARS = ["-wal", "-shm", "-journal"]
const INITIAL_MIGRATION = "20261104022050_init_crm_schema"
const REQUIRED_TABLES = ["User", "Session", "Account", "Verification", "Company", "Contact", "PipelineStage", "Deal", "Project", "Task", "Activity"]

export function parseRestoreArgs(argv) {
  const flags = argv.filter((a) => a.startsWith("-"))
  const positional = argv.filter((a) => !a.startsWith("-"))
  if (positional.length !== 1 || flags.some((f) => f !== "--force")) {
    throw new RestoreError(`${USAGE}\nполучено: ${JSON.stringify(argv)}`)
  }
  return { backup: positional[0], force: flags.includes("--force") }
}

function assertSelfContained(path) {
  const side = SIDECARS.filter((suffix) => existsSync(path + suffix))
  if (side.length) throw new RestoreError(`Копия не самодостаточна: рядом с ${path} лежат ${side.join(", ")}`)
}

function readSnapshot(path) {
  assertSelfContained(path)
  const bytes = Buffer.alloc(20)
  const fd = openSync(path, "r")
  try {
    readSync(fd, bytes, 0, bytes.length, 0)
  } finally {
    closeSync(fd)
  }
  if (bytes[18] === 2 || bytes[19] === 2) {
    throw new RestoreError("Копия в режиме WAL — сделайте однофайловую копию через db:backup")
  }
  let db
  try {
    db = new Database(path, { readonly: true, fileMustExist: true })
    const integrity = db.pragma("quick_check", { simple: true })
    if (integrity !== "ok") throw new RestoreError(`Копия не прошла quick_check: ${integrity}`)
    if (db.pragma("foreign_key_check").length) throw new RestoreError("В копии нарушены внешние ключи")
    const tables = snapshotCounts(db)
    if (!tables.some((table) => table.table === "_prisma_migrations")) {
      throw new RestoreError("В копии нет журнала миграций _prisma_migrations — это не база Corvid")
    }
    const initial = db.prepare(
      "SELECT 1 FROM _prisma_migrations WHERE migration_name = ? AND finished_at IS NOT NULL AND rolled_back_at IS NULL",
    ).get(INITIAL_MIGRATION)
    if (!initial || REQUIRED_TABLES.some((name) => !tables.some((table) => table.table === name))) {
      throw new RestoreError("Копия не содержит исходную схему и миграцию Corvid")
    }
    return { tables, rows: tables.reduce((sum, table) => sum + table.rows, 0) }
  } catch (error) {
    if (error instanceof RestoreError) throw error
    throw new RestoreError(/not a database/i.test(error.message)
      ? `${path} не является базой SQLite`
      : `${path} не читается: ${error.message}`)
  } finally {
    db?.close()
  }
}

async function fileHash(path) {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest("hex")
}

function assertTargetFree(target) {
  const db = new Database(target, { timeout: 0, fileMustExist: true })
  try {
    // Switching out of WAL also refuses readers that do not participate in the application lease.
    db.pragma("journal_mode = DELETE")
    db.exec("BEGIN EXCLUSIVE")
    db.exec("ROLLBACK")
  } catch (error) {
    throw new RestoreError(`Цель занята — остановите приложение и повторите: ${error.message}`)
  } finally {
    db.close()
  }
}

function assertDifferentFiles(backup, target, existing) {
  const sameFile = existing && statSync(backup).dev === statSync(target).dev && statSync(backup).ino === statSync(target).ino
  if (resolve(backup) === resolve(target) || sameFile) throw new RestoreError("Копия и цель — один и тот же файл")
}

export async function restoreBackup({ backup, target = DB_PATH, backupDir = BACKUP_DIR, force = false, key = null }) {
  if (!existsSync(backup)) throw new RestoreError(`Копия не найдена: ${backup}`)
  const previouslyExisted = existsSync(target)
  assertDifferentFiles(backup, target, previouslyExisted)
  // Самостоятельность проверяется у ИСХОДНОГО пути: после расшифровки во временный
  // каталог чужие wal/shm рядом с копией перестали бы быть видны.
  assertSelfContained(backup)
  const encrypted = isEncryptedFile(backup)
  if (encrypted && !key) {
    throw new RestoreError("Копия зашифрована: задайте BACKUP_KEY (тот же ключ, что при создании)")
  }

  const leaseHeld = []
  let stagingDir
  let safety
  let replaced = false
  try {
    stagingDir = mkdtempSync(join(dirname(target), ".restoring-"))
    const input = join(stagingDir, "input.db")
    if (encrypted) await decryptFile(backup, input, key)
    else copyFileSync(backup, input, constants.COPYFILE_EXCL)
    const snapshot = readSnapshot(input)
    if (previouslyExisted && !force) throw new RestoreError(`${target} уже существует — для перезаписи нужен --force`)

    const lease = acquireDatabaseLease(target, true)
    leaseHeld.push(lease)
    // Decryption may have yielded while the application initialized a missing
    // target. Decide replacement consent and safety backup under the lease.
    const existing = existsSync(target)
    assertDifferentFiles(backup, target, existing)
    if (existing && !force) throw new RestoreError(`${target} уже существует — для перезаписи нужен --force`)
    if (existing) assertTargetFree(target)
    const staging = join(stagingDir, "snapshot.db")
    copyFileSync(input, staging, constants.COPYFILE_EXCL)
    const staged = readSnapshot(staging)
    const problems = diffSnapshot(snapshot.tables, staged.tables)
    if (problems.length) throw new RestoreError(`Промежуточная копия отличается: ${problems.join("; ")}`)
    const hash = await fileHash(staging)
    safety = existing
      ? (await createBackup({ dbPath: target, backupDir, lease, key })).target
      : null
    for (const suffix of SIDECARS) rmSync(target + suffix, { force: true })
    renameSync(staging, target)
    replaced = true
    const restored = readSnapshot(target)
    if (diffSnapshot(snapshot.tables, restored.tables).length ||
        await fileHash(target) !== hash) {
      throw new RestoreError("Восстановленная база отличается от проверенной копии")
    }
    return { target, safety, tables: restored.tables.length, rows: restored.rows }
  } catch (error) {
    if (replaced && safety) {
      try {
        const rollback = join(stagingDir, "rollback.db")
        // Страховочная копия создана с тем же ключом: перед подменой её нужно
        // расшифровать, иначе в рабочую базу ляжет шифртекст.
        if (key && isEncryptedFile(safety)) await decryptFile(safety, rollback, key)
        else copyFileSync(safety, rollback, constants.COPYFILE_EXCL)
        for (const suffix of SIDECARS) rmSync(target + suffix, { force: true })
        renameSync(rollback, target)
      } catch (rollbackError) {
        throw new RestoreError(`Сбой восстановления и отката: ${error.message}; ${rollbackError.message}. Копия прежнего состояния: ${safety}`)
      }
    }
    if (replaced && !safety) {
      for (const suffix of ["", ...SIDECARS]) rmSync(target + suffix, { force: true })
    }
    throw new RestoreError(`Восстановление не выполнено: ${error.message}` + (safety ? `; прежнее состояние: ${safety}` : ""))
  } finally {
    try {
      if (stagingDir) rmSync(stagingDir, { recursive: true, force: true })
    } finally {
      for (const lease of leaseHeld) lease.close()
    }
  }
}

async function main() {
  const args = parseRestoreArgs(process.argv.slice(2))
  const result = await restoreBackup({ ...args, key: backupKey() })
  console.log(`Восстановлено: ${result.target} из ${args.backup} (${result.tables} таблиц, ${result.rows} строк)` +
    (result.safety ? `; прежнее состояние: ${result.safety}` : ""))
  console.log("Дальше: npx prisma migrate status, затем запуск приложения")
}
const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isMain) main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
