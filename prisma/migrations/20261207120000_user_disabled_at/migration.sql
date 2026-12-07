-- Волна D: административное отключение пользователя.
-- SQL = вывод `prisma migrate diff --from-migrations prisma/migrations
-- --to-schema prisma/schema.prisma --script`, сверен `npm run db:check`.
-- Аддитивно: ни одна колонка не удалена и не изменена, пользователи и их
-- записи (сделки, задачи, активности) остаются на месте — отключается доступ,
-- а не история.

-- AlterTable
ALTER TABLE "User" ADD COLUMN "disabledAt" DATETIME;
