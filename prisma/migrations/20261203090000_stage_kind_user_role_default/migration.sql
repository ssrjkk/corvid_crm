-- V39: тип этапа воронки и безопасная роль по умолчанию.
--
-- 1. PipelineStage.kind: WON/LOST больше не определяются по имени этапа.
--    Существующие стандартные этапы размечаются по прежним именам один раз;
--    дальше имя можно менять свободно.
-- 2. User.role: новый пользователь по умолчанию VIEWER, а не ADMIN.
--    Публичная регистрация закрыта; роли выдаёт администратор.

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_PipelineStage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "order" INTEGER NOT NULL DEFAULT 0,
    "color" TEXT DEFAULT '#6b7280',
    "kind" TEXT NOT NULL DEFAULT 'OPEN',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_PipelineStage" ("color", "createdAt", "id", "name", "order", "updatedAt") SELECT "color", "createdAt", "id", "name", "order", "updatedAt" FROM "PipelineStage";
DROP TABLE "PipelineStage";
ALTER TABLE "new_PipelineStage" RENAME TO "PipelineStage";
UPDATE "PipelineStage" SET "kind" = 'WON' WHERE "name" = 'Выиграна';
UPDATE "PipelineStage" SET "kind" = 'LOST' WHERE "name" = 'Проиграна';
CREATE TABLE "new_User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "emailVerified" BOOLEAN NOT NULL DEFAULT false,
    "image" TEXT,
    "role" TEXT NOT NULL DEFAULT 'VIEWER',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_User" ("createdAt", "email", "emailVerified", "id", "image", "name", "role", "updatedAt") SELECT "createdAt", "email", "emailVerified", "id", "image", "name", "role", "updatedAt" FROM "User";
DROP TABLE "User";
ALTER TABLE "new_User" RENAME TO "User";
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
