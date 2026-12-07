import Database from "better-sqlite3"
import { copyFileSync, existsSync, renameSync, rmSync } from "node:fs"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { BACKUP_DIR, DB_PATH, createBackup, snapshotCounts } from "./db-backup.mjs"

/**
 * Восстановление базы из копии `npm run db:backup` (волна A).
 *
 * Порядок жёсткий: сначала доказывается пригодность копии (один файл без wal/shm,
 * `quick_check` = ok, журнал миграций на месте), затем согласие на перезапись,
 * исключительный захват цели и предвосстановительная копия того, что на ней
 * стоит. Ошибка на любом шаге оставляет цель нетронутой.
 *
 * Цель чистится вместе с сайдкарами (`-wal`, `-shm`, `-journal`): орфанный wal от
 * ранее удалённой базы SQLite домешивает в восстановленный файл строки, которых в
 * копии нет. Замер 07.12.2026: при удалении только основного файла в цели появлялась
 * строка `m6-ghost`, которой в копии не было; проверено уже после подмены.
 *
 * Использование: node scripts/db-restore.mjs backups/corvid-YYYYMMDD-HHmmss.db --force
 * Переменные: DATABASE_URL (как у prisma), BACKUP_DIR ("backups").
 */

class RestoreError extends Error {}

const USAGE = "использование: node scripts/db-restore.mjs <путь-к-копии.db> --force"
const SIDECARS = ["-wal", "-shm", "-journal"]

/** Разбор аргументов: копия ровно одна, согласие — только явный флаг. */
export function parseRestoreArgs(argv) {
  const flags = argv.filter((a) => a.startsWith("-"))
  const positional = argv.filter((a) => !a.startsWith("-"))
  const unknown = flags.filter((f) => f !== "--force")
  if (positional.length !== 1 || unknown.length > 0) {
    throw new RestoreError(`${USAGE}\nполучено: ${JSON.stringify(argv)}`)
  }
  return { backup: positional[0], force: flags.includes("--force") }
}

/** Снимок копии: состав и число строк. Одновременно — проверка пригодности. */
function readSnapshot(path, { requireMigrations = true } = {}) {
  const side = SIDECARS.filter((suffix) => existsSync(path + suffix))
  if (side.length > 0) {
    throw new RestoreError(
      `Копия не самодостаточна: рядом с ${path} лежат ${side.join(", ")}. ` +
        "Резервная копия Corvid — один файл; сделайте `npm run db:backup` заново.",
    )
  }
  let db
  try {
    db = new Database(path, { readonly: true, fileMustExist: true })
  } catch (error) {
    throw unreadable(path, error)
  }
  try {
    const integrity = db.pragma("quick_check", { simple: true })
    if (integrity !== "ok") {
      throw new RestoreError(`Копия не прошла quick_check («${integrity}») — восстановление НЕ начато`)
    }
    const tables = snapshotCounts(db)
    if (requireMigrations && !tables.some((t) => t.table === "_prisma_migrations")) {
      throw new RestoreError(
        `В ${path} нет журнала миграций (_prisma_migrations) — это не база Corvid, восстановление НЕ начато`,
      )
    }
    return { tables, rows: tables.reduce((sum, t) => sum + t.rows, 0) }
  } catch (error) {
    throw error instanceof RestoreError ? error : unreadable(path, error)
  } finally {
    db.close()
  }
}

function unreadable(path, error) {
  return /not a database|file is not a database/i.test(error.message)
    ? new RestoreError(`${path} не является базой SQLite — восстановление НЕ начато`)
    : new RestoreError(`${path} не читается: ${error.message} — восстановление НЕ начато`)
}

/** Цель не должна быть занята приложением: перезапись живого файла рассинхронизирует wal. */
function assertTargetFree(target) {
  let db
  try {
    db = new Database(target, { timeout: 0 })
  } catch (error) {
    throw new RestoreError(
      `Цель ${target} не открыта для проверки (${error.message}) — остановите приложение и повторите`,
    )
  }
  try {
    db.exec("BEGIN IMMEDIATE")
    db.exec("ROLLBACK")
  } catch (error) {
    throw new RestoreError(
      `Цель ${target} занята другим процессом (обычно — запущенное приложение): ${error.message}. ` +
        "Остановите сервер и повторите.",
    )
  } finally {
    db.close()
  }
}

export async function restoreBackup({ backup, target = DB_PATH, backupDir = BACKUP_DIR, force = false }) {
  if (!existsSync(backup)) throw new RestoreError(`Копия не найдена: ${backup}`)
  if (resolve(backup) === resolve(target)) {
    throw new RestoreError("Копия и цель — один и тот же файл: нечего восстанавливать")
  }
  const snapshot = readSnapshot(backup)

  if (existsSync(target)) {
    if (!force) {
      throw new RestoreError(
        `${target} уже существует и будет перезаписан. ` +
          "Повторите с --force, если именно это и нужно.",
      )
    }
    assertTargetFree(target)
  }

  // Сначала обратный ход: то, что стоит на месте, уходит в backups/ до любых изменений.
  const safety = existsSync(target)
    ? (await createBackup({ dbPath: target, backupDir })).target
    : null

  // Имя с .db обязательно: сайдкары SQLite тогда называются `…-wal`/`…-shm`
  // и попадают под уже существующие правила .gitignore (`*.db-wal`).
  const staging = `${target}.restoring-${process.pid}.db`
  try {
    copyFileSync(backup, staging)
    // Однофайловый режим до подмены: чтение wal-mode копии создаёт рядом
    // -shm/-wal, которые осиротели бы после rename и домешались в цель.
    let staged
    try {
      staged = new Database(staging)
      staged.pragma("journal_mode = DELETE")
    } catch (error) {
      throw unreadable(staging, error)
    } finally {
      staged?.close()
    }
    readSnapshot(staging)
    for (const suffix of ["", ...SIDECARS]) rmSync(target + suffix, { force: true })
    renameSync(staging, target)
  } catch (error) {
    for (const suffix of ["", ...SIDECARS]) rmSync(staging + suffix, { force: true })
    throw new RestoreError(
      `Восстановление сорвалось: ${error.message}. ` +
        (safety ? `Прежнее состояние забэкаплено: ${safety}` : "Цель не изменялась"),
    )
  }

  const restored = readSnapshot(target)
  if (restored.rows !== snapshot.rows || restored.tables.length !== snapshot.tables.length) {
    throw new RestoreError(
      `Восстановленная база отличается от копии: ${restored.rows} строк против ${snapshot.rows}. ` +
        (safety ? `Прежнее состояние забэкаплено: ${safety}` : ""),
    )
  }
  return { target, safety, tables: restored.tables.length, rows: restored.rows }
}

async function main() {
  let args
  try {
    args = parseRestoreArgs(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exit(1)
    return
  }
  const result = await restoreBackup(args)
  console.log(
    `Восстановлено: ${result.target} из ${args.backup} ` +
      `(${result.tables} таблиц, ${result.rows} строк)` +
      (result.safety ? `; прежнее состояние: ${result.safety}` : ""),
  )
  console.log("Дальше: npx prisma migrate status, затем запуск приложения")
}

// Запуск только при прямом вызове (vitest импортирует модуль ради чистых функций).
const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isMain) {
  main().catch((error) => {
    console.error(
      error instanceof RestoreError ? error.message : `Восстановление не выполнено: ${error.message}`,
    )
    process.exit(1)
  })
}
