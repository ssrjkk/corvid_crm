import Database from "better-sqlite3"
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { acquireDatabaseLease } from "./db-access-lock.mjs"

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

export const BACKUP_NAME_RE = /^corvid-\d{8}-\d{6}(-\d{3})?\.db$/

export function backupFileName(date = new Date(), ordinal = 1) {
  const pad = (n, len = 2) => String(n).padStart(len, "0")
  const stamp =
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  return ordinal > 1 ? `corvid-${stamp}-${pad(ordinal, 3)}.db` : `corvid-${stamp}.db`
}

export function selectBackupsToDelete(files, keep) {
  const key = (name) => name.replace(/(?:-(\d{3}))?\.db$/, (_, ordinal) => `-${ordinal ?? "001"}`)
  const sorted = [...files].sort((a, b) => key(b).localeCompare(key(a)))
  return sorted.slice(Math.max(0, keep))
}

class BackupError extends Error {}

export function parseKeep(raw, fallback = DEFAULT_KEEP) {
  if (raw === undefined || raw === null) return fallback
  const text = String(raw).trim()
  const value = Number(text)
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < MIN_KEEP) {
    throw new BackupError(
      `BACKUP_KEEP должно быть целым числом не меньше ${MIN_KEEP}, получено ${JSON.stringify(raw)} — ` +
        "бэкап НЕ запущен, существующие копии не тронуты",
    )
  }
  return value
}

export function firstFreeBackupName(existing, date = new Date()) {
  const base = backupFileName(date).slice(0, -3)
  const ordinals = existing
    .filter((name) => BACKUP_NAME_RE.test(name) && (name === `${base}.db` || name.startsWith(`${base}-`)))
    .map((name) => Number(name.match(/-(\d{3})\.db$/)?.[1] ?? 1))
  const ordinal = Math.max(0, ...ordinals) + 1
  if (ordinal > 999) throw new BackupError(`На одну секунду пришлось больше 999 копий — повторите позже`)
  return backupFileName(date, ordinal)
}

export function snapshotCounts(db) {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
  return tables.map(({ name }) => {
    const rows = db.prepare(`SELECT COUNT(*) AS rows FROM "${name.replace(/"/g, '""')}"`).get()
    return { table: name, rows: rows.rows }
  })
}

export function diffSnapshot(baseline, copy) {
  const problems = []
  const byName = new Map(copy.map((row) => [row.table, row.rows]))
  for (const { table, rows } of baseline) {
    if (!byName.has(table)) problems.push(`пропала таблица ${table}`)
    else if (byName.get(table) !== rows) problems.push(`в ${table}: ${byName.get(table)} строк вместо ${rows}`)
  }
  for (const { table } of copy) {
    if (!baseline.some((row) => row.table === table)) problems.push(`лишняя таблица ${table}`)
  }
  return problems
}

export async function createBackup({
  dbPath = DB_PATH, backupDir = BACKUP_DIR, now = new Date(), lease,
} = {}) {
  if (!existsSync(dbPath)) throw new BackupError(`База не найдена: ${dbPath}`)
  const access = lease ?? acquireDatabaseLease(dbPath)
  let tempDir
  try {
    mkdirSync(backupDir, { recursive: true })
    tempDir = mkdtempSync(join(backupDir, `${backupFileName(now)}.tmp-`))
    const tmp = join(tempDir, "snapshot.db")
    let baseline
    const src = new Database(dbPath, { readonly: true, fileMustExist: true, timeout: OPEN_TIMEOUT_MS })
    try {
      // Counts and backup must read the same snapshot despite concurrent commits.
      src.exec("BEGIN")
      baseline = snapshotCounts(src)
      await src.backup(tmp)
    } finally {
      src.close()
    }

    const copy = new Database(tmp, { fileMustExist: true, timeout: OPEN_TIMEOUT_MS })
    let counted
    try {
      copy.pragma("journal_mode = DELETE")
      const integrity = copy.pragma("quick_check", { simple: true })
      if (integrity !== "ok") throw new BackupError(`quick_check: ${integrity}`)
      counted = snapshotCounts(copy)
      const problems = diffSnapshot(baseline, counted)
      if (problems.length) throw new BackupError(`Копия не совпала со снапшотом: ${problems.join("; ")}`)
    } finally {
      copy.close()
    }

    const size = statSync(tmp).size
    for (;;) {
      const target = join(backupDir, firstFreeBackupName(readdirSync(backupDir), now))
      try {
        // A hard link publishes the complete file atomically without replacing an existing name.
        linkSync(tmp, target)
        return { target, tables: counted.length, rows: counted.reduce((sum, row) => sum + row.rows, 0), size }
      } catch (error) {
        if (error.code !== "EEXIST") throw error
      }
    }
  } catch (error) {
    const message = /not a database/i.test(error.message) ? `${dbPath} не является базой SQLite` : error.message
    throw new BackupError(`${message} — бэкап НЕ создан`)
  } finally {
    try {
      if (tempDir) rmSync(tempDir, { recursive: true, force: true })
    } finally {
      if (!lease) access.close()
    }
  }
}

async function main() {
  const keep = parseKeep(process.env.BACKUP_KEEP)
  mkdirSync(BACKUP_DIR, { recursive: true })
  const rotation = acquireDatabaseLease(join(dirname(resolve(BACKUP_DIR)), `${basename(BACKUP_DIR)}.rotation`), true)
  try {
    await backupAndRotate(keep)
  } finally {
    rotation.close()
  }
}

async function backupAndRotate(keep) {
  const { target, tables, rows, size } = await createBackup()
  const files = readdirSync(BACKUP_DIR).filter((name) => BACKUP_NAME_RE.test(name))
  // A clock adjustment must not cause retention to remove the just-created snapshot.
  const others = files.filter((name) => name !== basename(target))
  const stale = selectBackupsToDelete(others, keep - 1)
  const failed = []
  for (const file of stale) {
    try {
      unlinkSync(join(BACKUP_DIR, file))
    } catch (error) {
      if (error.code !== "ENOENT") failed.push(file)
    }
  }
  console.log(
    `Бэкап создан: ${target} (${(size / 1024).toFixed(1)} KB, таблиц: ${tables}, строк: ${rows} — состав сверен со снапшотом)` +
      (stale.length ? `; удалено старых: ${stale.length - failed.length}` : ""),
  )
  if (failed.length) console.error(`ВНИМАНИЕ: ротация не смогла удалить: ${failed.join(", ")}`)
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isMain) main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
