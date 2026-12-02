-- Волна 4: сохранённый итог счёта + индексы под ограниченные списки.
-- Аддитивная миграция: ни одна существующая колонка не удалена и не изменена.
-- SQLite пересоздаёт Invoice ради новой NOT NULL-колонки — данные строк
-- переносит INSERT ... SELECT из самого diff (см. ниже), позиции не теряются.
-- SQL = вывод `prisma migrate diff --from-migrations prisma/migrations
-- --to-schema prisma/schema.prisma --script`, сверен `npm run db:check`.

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Invoice" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "number" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "issueDate" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dueDate" DATETIME,
    "paidAt" DATETIME,
    "currency" TEXT NOT NULL DEFAULT 'RUB',
    "total" REAL NOT NULL DEFAULT 0,
    "note" TEXT,
    "companyId" TEXT,
    "contactId" TEXT,
    "dealId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Invoice_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Invoice_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Invoice_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "Deal" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Invoice" ("companyId", "contactId", "createdAt", "currency", "dealId", "dueDate", "id", "issueDate", "note", "number", "paidAt", "status", "updatedAt") SELECT "companyId", "contactId", "createdAt", "currency", "dealId", "dueDate", "id", "issueDate", "note", "number", "paidAt", "status", "updatedAt" FROM "Invoice";
DROP TABLE "Invoice";
ALTER TABLE "new_Invoice" RENAME TO "Invoice";
CREATE UNIQUE INDEX "Invoice_number_key" ON "Invoice"("number");
CREATE INDEX "Invoice_companyId_idx" ON "Invoice"("companyId");
CREATE INDEX "Invoice_contactId_idx" ON "Invoice"("contactId");
CREATE INDEX "Invoice_dealId_idx" ON "Invoice"("dealId");
CREATE INDEX "Invoice_createdAt_idx" ON "Invoice"("createdAt");
CREATE INDEX "Invoice_status_idx" ON "Invoice"("status");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "Activity_createdAt_idx" ON "Activity"("createdAt");

-- CreateIndex
CREATE INDEX "Company_createdAt_idx" ON "Company"("createdAt");

-- CreateIndex
CREATE INDEX "Contact_createdAt_idx" ON "Contact"("createdAt");

-- CreateIndex
CREATE INDEX "Deal_createdAt_idx" ON "Deal"("createdAt");

-- CreateIndex
CREATE INDEX "Project_createdAt_idx" ON "Project"("createdAt");


-- Пересчёт итога для уже существующих счетов. Та же арифметика, что в
-- src/lib/money.ts: каждая позиция округляется до копеек, сумма — нет смысла
-- округлять второй раз (слагаемые уже имеют ≤2 знаков). SQLite ROUND(x,2)
-- округляет от нуля, Math.round — вверх; для неположительных цен расхождения
-- нет, qty/price валидируются как неотрицательные (invoiceItemsSchema).
UPDATE "Invoice" SET "total" = COALESCE((
  SELECT SUM(ROUND("InvoiceItem"."qty" * "InvoiceItem"."price", 2))
  FROM "InvoiceItem"
  WHERE "InvoiceItem"."invoiceId" = "Invoice"."id"
), 0);
