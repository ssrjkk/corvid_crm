-- Этап 2 (ТЗ §4.1): входящие заявки из verso.
-- Аддитивная миграция: ни одна существующая таблица, колонка и индекс не тронуты.
-- SQL = вывод `prisma migrate diff --from-migrations prisma/migrations
-- --to-schema prisma/schema.prisma --script`, сверен `npm run db:check`.
-- Статусы живут как TEXT с DEFAULT (см. 20261104022050_init_crm_schema:97,147) —
-- новый enum LeadStatus не требует правки существующих колонок.

-- CreateTable
CREATE TABLE "Lead" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sourceEventId" TEXT,
    "name" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "telegram" TEXT,
    "message" TEXT,
    "meta" TEXT,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "contactId" TEXT,
    "dealId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Lead_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Lead_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "Deal" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "Lead_sourceEventId_key" ON "Lead"("sourceEventId");

-- CreateIndex
CREATE INDEX "Lead_status_createdAt_idx" ON "Lead"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Lead_email_idx" ON "Lead"("email");

-- CreateIndex
CREATE INDEX "Lead_createdAt_idx" ON "Lead"("createdAt");
