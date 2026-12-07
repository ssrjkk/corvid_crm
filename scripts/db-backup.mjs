import Database from "better-sqlite3"
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

/**
 * Бэкап SQLite через online backup API (V27 «Ресурсы», волна A).
 *
 * Прежняя форма — `PRAGMA wal_checkpoint(TRUNCATE)` + копирование основного
 * файла — теряла закоммиченные транзакции: живой читатель держит старый снимок,
 * checkpoint возвращает busy и оставляет кадры в wal, а копирование выглядит
 * успехом. Замер 07.12.2026 на временной базе через `npm run db:backup`: 3
 * закоммиченные строки в источнике → 1 в копии, код 0, `quick_check` = ok, в
 * логе «чекпоинт записал 0 кадр(ов) wal». Здесь копирует сам SQLite
 * (`sqlite3_backup_step` читает сквозь wal), поэтому чекпоинт живому приложению
 * не нужен и не вызывается.
 *
 * Снимок счётчиков берётся в той же read-транзакции, что и копия, — сверка
 * точная (==, а не «≥») и не зависит от того, что успело измениться в живом
 * файле во время копирования. Проверка доказывает состав снапшота (таблицы и
 * число строк) и структурную целостность копии (`quick_check`); она не
 * сравнивает содержимое ячеек.
 *
 * Использование: npm run db:backup
 * Переменные: DATABASE_URL (как у prisma), BACKUP_DIR ("backups"),
 * BACKUP_KEEP (сколько хранить, 10, целое ≥ 1).
 */

const DB_URL =
  process.env.DATABASE_URL ??
  (() => {
    try {
      return readFileSync(".env", "utf8").match(/^DATABASE_URL="?([^"\r\n]+)"?/m)?.[1]
    } catch {
      return undefined
    }
  })() ??
  "file:./dev.db"
export const DB_PATH = DB_URL.replace(/^file:/, "").trim()

export const BACKUP_DIR = (process.env.BACKUP_DIR || "backups").trim()
const DEFAULT_KEEP = 10
const MIN_KEEP = 1
const OPEN_TIMEOUT_MS = 5000

/** Имя, которое создаёт скрипт: ротация удаляет только такие файлы. */
export const BACKUP_NAME_RE = /^corvid-\d{8}-\d{6}(-\d{3})?\.db$/

/** Имя копии: corvid-YYYYMMDD-HHmmss.db, при коллизии — суффикс -002, -003. */
export function backupFileName(date = new Date(), ordinal = 1) {
  const pad = (n, len = 2) => String(n).padStart(len, "0")
  const stamp =
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  return ordinal > 1 ? `corvid-${stamp}-${pad(ordinal, 3)}.db` : `corvid-${stamp}.db`
}

/**
 * Чистая ротация: из списка имён возвращает те, что надо УДАЛИТЬ,
 * чтобы осталось `keep` самых свежих (лексикографический порядок имён
 * = хронологический благодаря формату таймстампа). Соответствие шаблону
 * не проверяет — вызывающая сторона уже отфильтровала свои файлы.
 */
export function selectBackupsToDelete(files, keep) {
  const sorted = [...files].sort().reverse() // свежие первыми
  return sorted.slice(Math.max(0, keep))
}

class BackupError extends Error {}

/**
 * BACKUP_KEEP: пусто (переменная не задана) → дефолт; всё остальное обязано быть
 * целым ≥ MIN_KEEP. Прежний `parseInt(x) || DEFAULT` молча превращал «0» в 10, а
 * «-1» оставлял −1 — и ротация стирала все копии вместе со свежей.
 */
export function parseKeep(raw, fallback = DEFAULT_KEEP) {
  if (raw === undefined || raw === null) return fallback
  const text = String(raw).trim()
  if (!/^\d+$/.test(text) || Number.parseInt(text, 10) < MIN_KEEP) {
    throw new BackupError(
      `BACKUP_KEEP должно быть целым числом не меньше ${MIN_KEEP}, получено ${JSON.stringify(raw)} — ` +
        `бэкап НЕ запущен, существующие копии не тронуты`,
    )
  }
  return Number.parseInt(text, 10)
}

/** Первое свободное имя для данной секунды: две копии за секунду не перезаписывают друг друга. */
export function firstFreeBackupName(existing, date = new Date()) {
  const taken = new Set(existing)
  for (let ordinal = 1; ordinal <= 999; ordinal += 1) {
    const name = backupFileName(date, ordinal)
    if (!taken.has(name)) return name
  }
  throw new BackupError(`На одну секунду пришлось больше 999 копий — освободите ${BACKUP_DIR}`)
}

/** Таблицы и число строк в них — тот минимум, который обязан пережить копию. */
export function snapshotCounts(db) {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
  return tables.map(({ name }) => {
    const rows = db.prepare(`SELECT COUNT(*) AS rows FROM "${name.replace(/"/g, '""')}"`).get()
    return { table: name, rows: rows.rows }
  })
}

/**
 * Сверка копии со снапшотом: список таблиц и число строк в них. Пустой массив —
 * копия повторяет снимок; иначе — конкретный перечень расхождений.
 */
export function diffSnapshot(baseline, copy) {
  const problems = []
  const byName = new Map(copy.map((row) => [row.table, row.rows]))
  for (const { table, rows } of baseline) {
    if (!byName.has(table)) problems.push(`пропала таблица ${table}`)
    else if (byName.get(table) !== rows) {
      problems.push(`в ${table}: ${byName.get(table)} строк вместо ${rows}`)
    }
  }
  for (const { table } of copy) {
    if (!baseline.some((row) => row.table === table)) problems.push(`лишняя таблица ${table}`)
  }
  return problems
}

function removeArtifact(path) {
  for (const candidate of [path, `${path}-wal`, `${path}-shm`, `${path}-journal`]) {
    try {
      rmSync(candidate, { force: true })
    } catch {
      // помехой не является: временный файл будет перезаписан следующим прогоном
    }
  }
}

function describeOpenFailure(dbPath, error) {
  if (/not a database|file is not a database/i.test(error.message)) {
    return new BackupError(`${dbPath} не является базой SQLite (битый или чужой файл) — бэкап НЕ создан`)
  }
  if (/unable to open database file|ENOENT/i.test(error.message)) {
    return new BackupError(`База не найдена или не открыта: ${dbPath} — бэкап НЕ создан`)
  }
  return new BackupError(`${dbPath} не читается: ${error.message} — бэкап НЕ создан`)
}

/**
 * Один снапшот: копия → проверка → атомарная публикация.
 * Возвращает { target, tables, rows }; при любой неудаче копии в BACKUP_DIR не остаётся.
 */
export async function createBackup({ dbPath = DB_PATH, backupDir = BACKUP_DIR, now = new Date() } = {}) {
  if (!existsSync(dbPath)) {
    throw new BackupError(`База не найдена: ${dbPath} (DATABASE_URL=${DB_URL})`)
  }
  mkdirSync(backupDir, { recursive: true })
  const tmp = join(backupDir, `${backupFileName(now)}.tmp-${process.pid}`)

  let baseline
  let src
  try {
    src = new Database(dbPath, { timeout: OPEN_TIMEOUT_MS })
  } catch (error) {
    throw describeOpenFailure(dbPath, error)
  }
  try {
    src.exec("BEGIN")
    baseline = snapshotCounts(src)
    await src.backup(tmp, { stripWAL: true })
    src.exec("ROLLBACK")
  } catch (error) {
    try {
      src.exec("ROLLBACK")
    } catch {
      // транзакции уже может не быть
    }
    removeArtifact(tmp)
    throw describeOpenFailure(dbPath, error)
  } finally {
    src.close()
  }

  const problems = []
  let copy
  try {
    copy = new Database(tmp, { timeout: OPEN_TIMEOUT_MS })
  } catch (error) {
    removeArtifact(tmp)
    throw describeOpenFailure(tmp, error)
  }
  let counted = []
  try {
    // Копия приводится к обычному однофайловому режиму: wal ей не нужен, и
    // перенесённая на другую машину база читается без сайдкаров.
    copy.pragma("journal_mode = DELETE")
    const integrity = copy.pragma("quick_check", { simple: true })
    if (integrity !== "ok") problems.push(`quick_check вернул «${integrity}»`)
    counted = snapshotCounts(copy)
    problems.push(...diffSnapshot(baseline, counted))
  } finally {
    copy.close()
  }

  if (problems.length > 0) {
    removeArtifact(tmp)
    throw new BackupError(`Копия не совпала со снапшотом: ${problems.join("; ")} — бэкап НЕ создан`)
  }
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    if (existsSync(tmp + suffix)) unlinkSync(tmp + suffix)
  }

  const target = join(backupDir, firstFreeBackupName(readdirSync(backupDir), now))
  try {
    renameSync(tmp, target)
  } catch (error) {
    removeArtifact(tmp)
    throw new BackupError(
      `Копия проверена, но не опубликована (${error.message}) — бэкап НЕ создан, временный файл убран`,
    )
  }
  return {
    target,
    tables: counted.length,
    rows: counted.reduce((sum, row) => sum + row.rows, 0),
  }
}

function main() {
  // Лимит проверяется до любых операций с файлами: иначе некорректное значение
  // успевало стереть старые копии до собственной ошибки.
  let keep
  try {
    keep = parseKeep(process.env.BACKUP_KEEP)
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }

  createBackup({ now: new Date() })
    .then(({ target, tables, rows }) => {
      const files = readdirSync(BACKUP_DIR).filter((f) => BACKUP_NAME_RE.test(f))
      const stale = selectBackupsToDelete(files, keep)
      const failed = []
      for (const f of stale) {
        try {
          unlinkSync(join(BACKUP_DIR, f))
        } catch {
          failed.push(f)
        }
      }
      const size = (statSync(target).size / 1024).toFixed(1)
      console.log(
        `Бэкап создан: ${target} (${size} KB, таблиц: ${tables}, строк: ${rows} — состав сверен со снапшотом)` +
          (stale.length ? `; удалено старых: ${stale.length - failed.length}` : ""),
      )
      if (failed.length) {
        console.error(`ВНИМАНИЕ: копия цела, но ротация не смогла удалить: ${failed.join(", ")}`)
      }
    })
    .catch((error) => {
      console.error(error instanceof BackupError ? error.message : `Бэкап не создан: ${error.message}`)
      process.exit(1)
    })
}

// Запуск только при прямом вызове (vitest импортирует модуль ради чистых функций).
const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isMain) main()
