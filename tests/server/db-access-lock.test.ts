import { afterAll, describe, expect, it } from "vitest"
import { Worker } from "node:worker_threads"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import Database from "better-sqlite3"
import { acquireDatabaseLease } from "../../scripts/db-access-lock.mjs"

/**
 * Lease приложения живёт в отдельном файле `<db>.access.db` и держит длинную
 * read-транзакцию. Единственная запись в этот файл — создание таблицы
 * `access_lock`, и она была вне try/catch: на ЧИСТОМ файле параллельные
 * потребители (7 воркеров `next build` на этапе «Collecting page data», каждый
 * из которых импортирует `src/lib/prisma.ts`) выбивали друг друга мгновенным
 * SQLITE_BUSY, а текст ошибки утверждал «База закрыта на восстановление», когда
 * никакого восстановления не шло. Замер до правки: 12 падений из 40
 * параллельных lease (см. тест ниже), на прогретом файле — 0.
 *
 * Проверка идёт worker_threads, а не несколькими `acquireDatabaseLease` в этом
 * же процессе: гонка живёт в окне между «таблицы нет» и «CREATE упёрся в чужую
 * транзакцию», и в одном потоке это окно не развернуть.
 */

const LOCK_URL = pathToFileURL(join(process.cwd(), "scripts", "db-access-lock.mjs")).href
const WORKER_BODY = `
import { parentPort, workerData } from "node:worker_threads"
import { acquireDatabaseLease } from ${JSON.stringify(LOCK_URL)}
try {
  const lease = acquireDatabaseLease(workerData.db)
  setTimeout(() => { lease.close(); parentPort.postMessage("OK") }, workerData.hold)
} catch (e) {
  parentPort.postMessage("FAIL " + e.message)
}
`

/** n одновременных non-exclusive lease на чистом access-файле. */
function race(db: string, n: number, hold = 200): Promise<string[]> {
  return Promise.all(
    Array.from({ length: n }, () =>
      new Promise<string>((res) => {
        const worker = new Worker(WORKER_BODY, { eval: true, workerData: { db, hold } })
        worker.on("message", (m) => res(String(m)))
        worker.on("error", (e) => res(`FAIL ${e.message}`))
      }),
    ),
  )
}

describe("lease: перестартовая гонка за access-файлом", () => {
  const dir = mkdtempSync(join(tmpdir(), "corvid-lease-"))
  const clean = (name: string) => {
    for (const suffix of [
      "",
      "-journal",
      "-wal",
      "-shm",
      ".access.db",
      ".access.db-journal",
      ".access.db-wal",
      ".access.db-shm",
    ]) {
      try {
        rmSync(`${dir}/${name}${suffix}`)
      } catch {
        // файла нет — это и есть «чистый доступ»
      }
    }
  }

  it("все параллельные lease берутся, и ни один не врал про восстановление", async () => {
    const db = join(dir, "race.db")
    const rounds: string[][] = []
    for (let round = 0; round < 3; round++) {
      clean("race")
      rounds.push(await race(db, 8))
    }
    const fails = rounds.flat().filter((r) => r.startsWith("FAIL"))
    // Текст ошибки проверяется отдельно: «database is locked» без восстановления
    // — это ровно та ложь, из-за которой сборка падает на чистой базе.
    expect(
      fails.map((f) => f.slice(0, 120)),
      `из 24 параллельных lease упало ${fails.length}`,
    ).toEqual([])
  }, 60_000)

  it("чистый файл после гонки годится и для последовательных lease", async () => {
    const db = join(dir, "warm.db")
    clean("warm")
    const results = await race(db, 8)
    expect(results.filter((r) => r.startsWith("FAIL"))).toEqual([])
    const first = acquireDatabaseLease(db)
    const second = acquireDatabaseLease(db)
    expect(() => acquireDatabaseLease(db)).not.toThrow()
    second.close()
    first.close()
  }, 60_000)

  it("настоящее восстановление по-прежнему закрыто: правка не проглатывает конфликт", () => {
    const db = join(dir, "restore.db")
    clean("restore")
    const app = acquireDatabaseLease(db)
    try {
      expect(() => acquireDatabaseLease(db, true)).toThrow(/используется/)
    } finally {
      app.close()
    }
    const exclusive = acquireDatabaseLease(db, true)
    try {
      expect(() => acquireDatabaseLease(db)).toThrow(/восстановление/)
    } finally {
      exclusive.close()
    }
  })

  it("access-файл остаётся в rollback-journal: иначе запрет ничего не держит", () => {
    const db = join(dir, "journal.db")
    clean("journal")
    const lease = acquireDatabaseLease(db)
    try {
      const probe = new Database(`${db}.access.db`)
      try {
        expect(probe.pragma("journal_mode", { simple: true })).toBe("delete")
      } finally {
        probe.close()
      }
    } finally {
      lease.close()
    }
  })

  it("WAL на access-файле сделал бы запрет декорацией (замер, почему тест выше нужен)", () => {
    // В WAL читатели не блокируют писателя: exclusive проходит поверх живого
    // read-txn. Проверка на голых соединениях, без helper'а: именно на этом
    // замере держится тест про rollback-journal выше.
    const file = join(dir, "wal-probe.db")
    clean("wal-probe")
    const setup = new Database(file)
    setup.pragma("journal_mode = WAL")
    setup.exec("CREATE TABLE t (id INTEGER PRIMARY KEY)")
    setup.exec("INSERT INTO t (id) VALUES (1)")
    setup.close()
    const reader = new Database(file)
    reader.exec("BEGIN")
    reader.prepare("SELECT COUNT(*) FROM t").get()
    const other = new Database(file, { timeout: 0 })
    try {
      expect(() => other.exec("BEGIN EXCLUSIVE")).not.toThrow()
      other.exec("COMMIT")
    } finally {
      other.close()
      reader.exec("COMMIT")
      reader.close()
    }
  })

  afterAll(() => {
    // Windows: воркер ещё держит handle файла, и первая попытка даёт EPERM
    // (замерено на этом же тесте). Каталог живёт в %TEMP% — вешать из-за него
    // зелёный прогон нельзя, но и молча не чистить без повторов тоже.
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    } catch {
      // остался в %TEMP% — следующий прогон создаёт свой каталог
    }
  })
})
