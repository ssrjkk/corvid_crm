import Database from "better-sqlite3"

/**
 * Lease живёт в отдельном файле `<db>.access.db`: восстановление переставляет
 * саму базу, а запрет держится здесь — иначе между `close()` и перезаписью
 * файла приложение успело бы открыть старый файл. Приложение удерживает в этом
 * файле длинную read-транзакцию, `db-restore` — exclusive.
 *
 * Таблица для этого не нужна: `BEGIN` + чтение `sqlite_master` уже ставит
 * SHARED-замок (замер на пустом файле: `BEGIN EXCLUSIVE` из второго соединения
 * получает SQLITE_BUSY). Прежний код сначала создавал `access_lock` — единственный
 * write на файле, и вне try/catch. На чистом access-файле его одновременно
 * делали 7 воркеров `next build` («Collecting page data»), каждый из которых
 * импортирует `src/lib/prisma.ts`: победитель держал read-транзакцию, проигравший
 * упирался в неё мгновенным SQLITE_BUSY (timeout: 0) и падал с текстом «База
 * закрыта на восстановление», когда никакого восстановления не было. Замер до
 * правки: 9-12 падений из 24-40 параллельных lease; после правки писать нечему,
 * и гонка исчезает вместе с тестом `tests/server/db-access-lock.test.ts`.
 *
 * Файл обязан остаться в rollback-journal: в WAL читатели писателя не блокируют
 * (замер), и `BEGIN EXCLUSIVE` прошёл бы поверх живого lease — запрет
 * восстановления превратился бы в декорацию. Это же закреплено тестом.
 */
export function acquireDatabaseLease(dbPath, exclusive = false) {
  const lease = new Database(`${dbPath}.access.db`, { timeout: 0 })
  try {
    lease.exec(exclusive ? "BEGIN EXCLUSIVE" : "BEGIN")
    lease.prepare("SELECT COUNT(*) FROM sqlite_master").get()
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
