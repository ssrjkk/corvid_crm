-- Волна G (пункт аудита «у Task нет индекса под текущую сортировку/выборку по
-- статусу и сроку»).
-- SQL = вывод `prisma migrate diff --from-migrations prisma/migrations
-- --to-schema prisma/schema.prisma --script`, сверен `npm run db:check`.
-- Аддитивно: создаётся только индекс, данные не трогаются.
--
-- Три колонки, а не две: `tasks.getAll` сортирует `[status, dueDate, id]`, и на
-- паре (status, dueDate) SQLite оставлял «USE TEMP B-TREE FOR LAST TERM OF
-- ORDER BY» — третья часть порядка всё равно досортивалась. Замер планов
-- закреплён в tests/server/task-index.test.ts.

-- CreateIndex
CREATE INDEX "Task_status_dueDate_id_idx" ON "Task"("status", "dueDate", "id");
