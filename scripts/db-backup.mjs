import Database from "better-sqlite3"
import {
  appendFileSync,
  closeSync,
  createReadStream,
  createWriteStream,
  existsSync,
  fstatSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs"
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto"
import { pipeline } from "node:stream/promises"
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

/**
 * Шифрование копий (P2.4). Копия — это вся база клиента, уехавшая на диск,
 * флешку или в синхронизируемую папку; без шифрования её читает любой, у кого
 * есть файл. Ключ владельца живёт вне репозитория (env `BACKUP_KEY`), соль
 * и iv уникальны на файл, AES-256-GCM даёт и конфиденциальность, и проверку
 * целостности: подменённый файл не расшифруется.
 */
const MAGIC = Buffer.from("CVRBK1")
const SALT_BYTES = 16
const IV_BYTES = 12
const TAG_BYTES = 16
const HEADER_BYTES = MAGIC.length + SALT_BYTES + IV_BYTES
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }
export const BACKUP_KEY_MIN = 32

/** Ключ из окружения или `.env` (как DATABASE_URL): в репозитории его нет. */
export function backupKey() {
  const raw =
    process.env.BACKUP_KEY ??
    (() => {
      try {
        return readFileSync(".env", "utf8").match(/^BACKUP_KEY="?([^"\r\n]+)"?/m)?.[1]
      } catch {
        return undefined
      }
    })()
  const key = raw?.trim()
  if (!key) {
    throw new BackupError("BACKUP_KEY не задан: копия базы не шифруется по умолчанию и НЕ создана")
  }
  if (key.length < BACKUP_KEY_MIN) {
    throw new BackupError(`BACKUP_KEY короче ${BACKUP_KEY_MIN} символов — копия НЕ создана`)
  }
  return key
}

export function isEncryptedFile(path) {
  const head = Buffer.alloc(MAGIC.length)
  const fd = openSync(path, "r")
  try {
    readSync(fd, head, 0, head.length, 0)
  } finally {
    closeSync(fd)
  }
  return head.equals(MAGIC)
}

/**
 * Шифрует файл потоком: память не зависит от размера базы. Формат
 * `CVRBK1 | salt | iv | ciphertext | tag`; тег в конце, потому что GCM
 * выдаёт его только после последнего блока.
 */
export async function encryptFile(input, output, key) {
  const salt = randomBytes(SALT_BYTES)
  const iv = randomBytes(IV_BYTES)
  const derived = scryptSync(key, salt, 32, SCRYPT)
  const cipher = createCipheriv("aes-256-gcm", derived, iv)
  const out = createWriteStream(output, { flags: "wx" })
  out.write(Buffer.concat([MAGIC, salt, iv]))
  await pipeline(createReadStream(input), cipher, out)
  appendFileSync(output, cipher.getAuthTag())
}

/**
 * Расшифровывает файл потоком. Неверный ключ или подмена байтов дают отказ
 * GCM; недописанный output удаляется, чтобы полуфайл не выглядел копией.
 */
export async function decryptFile(input, output, key) {
  const header = Buffer.alloc(HEADER_BYTES)
  const tag = Buffer.alloc(TAG_BYTES)
  // Размер читается с открытого дескриптора (fstat), а не с пути до open:
  // между stat и open файл мог быть подменён (TOCTOU, CodeQL js/file-system-race).
  const fd = openSync(input, "r")
  let size
  try {
    size = fstatSync(fd).size
    if (size <= HEADER_BYTES + TAG_BYTES) throw new BackupError("Файл копии повреждён: слишком короткий")
    readSync(fd, header, 0, HEADER_BYTES, 0)
    readSync(fd, tag, 0, TAG_BYTES, size - TAG_BYTES)
  } finally {
    closeSync(fd)
  }
  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new BackupError("Файл копии не зашифрован форматом Corvid")
  }
  const salt = header.subarray(MAGIC.length, MAGIC.length + SALT_BYTES)
  const iv = header.subarray(MAGIC.length + SALT_BYTES, HEADER_BYTES)
  const decipher = createDecipheriv("aes-256-gcm", scryptSync(key, salt, 32, SCRYPT), iv)
  decipher.setAuthTag(tag)
  try {
    await pipeline(
      createReadStream(input, { start: HEADER_BYTES, end: size - TAG_BYTES - 1 }),
      decipher,
      createWriteStream(output, { flags: "wx" }),
    )
  } catch (error) {
    rmSync(output, { force: true })
    throw new BackupError(
      `Не удалось расшифровать копию (неверный BACKUP_KEY или файл повреждён): ${error.message}`,
    )
  }
}

export const BACKUP_NAME_RE = /^corvid-\d{8}-\d{6}(-\d{3})?\.db(?:\.enc)?$/

export function backupFileName(date = new Date(), ordinal = 1, ext = "") {
  const pad = (n, len = 2) => String(n).padStart(len, "0")
  const stamp =
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  const base = ordinal > 1 ? `corvid-${stamp}-${pad(ordinal, 3)}` : `corvid-${stamp}`
  return `${base}.db${ext}`
}

export function selectBackupsToDelete(files, keep) {
  const key = (name) =>
    name.replace(/(?:-(\d{3}))?\.db(?:\.enc)?$/, (_, ordinal) => `-${ordinal ?? "001"}`)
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

export function firstFreeBackupName(existing, date = new Date(), ext = "") {
  const base = backupFileName(date).slice(0, -3)
  const ordinals = existing
    .filter(
      (name) =>
        BACKUP_NAME_RE.test(name) &&
        (name === `${base}.db` || name.startsWith(`${base}.db.`) || name.startsWith(`${base}-`)),
    )
    .map((name) => Number(name.match(/-(\d{3})\.db(?:\.enc)?$/)?.[1] ?? 1))
  const ordinal = Math.max(0, ...ordinals) + 1
  if (ordinal > 999) throw new BackupError(`На одну секунду пришлось больше 999 копий — повторите позже`)
  return backupFileName(date, ordinal, ext)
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
  dbPath = DB_PATH, backupDir = BACKUP_DIR, now = new Date(), lease, key = null,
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

    // Ключ есть у CLI всегда; пустая копия без шифрования остаётся только для
    // внутренних вызовов (тесты) и явно помечается расширением `.db` без `.enc`.
    let publishable = tmp
    const ext = key ? ".enc" : ""
    if (key) {
      publishable = join(tempDir, "snapshot.db.enc")
      await encryptFile(tmp, publishable, key)
    }
    const size = statSync(publishable).size
    for (;;) {
      const target = join(backupDir, firstFreeBackupName(readdirSync(backupDir), now, ext))
      try {
        // A hard link publishes the complete file atomically without replacing an existing name.
        linkSync(publishable, target)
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
  const key = backupKey()
  mkdirSync(BACKUP_DIR, { recursive: true })
  const rotation = acquireDatabaseLease(join(dirname(resolve(BACKUP_DIR)), `${basename(BACKUP_DIR)}.rotation`), true)
  try {
    await backupAndRotate(keep, key)
  } finally {
    rotation.close()
  }
}

async function backupAndRotate(keep, key) {
  const { target, tables, rows, size } = await createBackup({ key })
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
