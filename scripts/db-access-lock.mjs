import Database from "better-sqlite3"

export function acquireDatabaseLease(dbPath, exclusive = false) {
  const lease = new Database(`${dbPath}.access.db`, { timeout: 0 })
  try {
    if (!lease.prepare("SELECT 1 FROM sqlite_master WHERE name = 'access_lock'").get()) {
      lease.exec("CREATE TABLE IF NOT EXISTS access_lock (id INTEGER PRIMARY KEY)")
    }
    lease.exec(exclusive ? "BEGIN EXCLUSIVE" : "BEGIN")
    lease.prepare("SELECT COUNT(*) FROM access_lock").get()
    return lease
  } catch (error) {
    lease.close()
    throw new Error(
      exclusive
        ? `База используется приложением или другим восстановлением — остановите приложение: ${error.message}`
        : `База закрыта на восстановление — повторите запуск позже: ${error.message}`,
    )
  }
}
