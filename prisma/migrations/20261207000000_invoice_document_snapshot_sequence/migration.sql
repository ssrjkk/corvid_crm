ALTER TABLE "Invoice" ADD COLUMN "issuedAt" DATETIME;
ALTER TABLE "Invoice" ADD COLUMN "clientNameSnapshot" TEXT;
ALTER TABLE "Invoice" ADD COLUMN "clientEmailSnapshot" TEXT;
ALTER TABLE "Invoice" ADD COLUMN "clientAddressSnapshot" TEXT;

-- Only one counter row is valid. Deleting invoices never resets this value.
CREATE TABLE "InvoiceSequence" (
    "id" INTEGER NOT NULL PRIMARY KEY DEFAULT 1 CHECK ("id" = 1),
    "lastValue" BIGINT NOT NULL DEFAULT 0 CHECK ("lastValue" >= 0)
);

-- Accept only complete, case-sensitive INV-[0-9]+ numbers, not CAST prefixes.
-- SQLite saturates an out-of-range integer at int64 max; allocation then fails
-- closed instead of issuing a lower (potentially already used) number.
INSERT INTO "InvoiceSequence" ("id", "lastValue")
SELECT 1, COALESCE(MAX(CAST(SUBSTR("number", 5) AS BIGINT)), 0)
FROM "Invoice"
WHERE SUBSTR("number", 1, 4) = 'INV-'
  AND LENGTH(SUBSTR("number", 5)) > 0
  AND SUBSTR("number", 5) NOT GLOB '*[^0-9]*'
  AND INSTR("number", CHAR(0)) = 0;

-- Best-effort legacy backfill: these are CURRENT known client values, not
-- reconstructed historical details. Deleted clients remain NULL. issueDate
-- is the only available legacy issuance date, including cancelled documents.
UPDATE "Invoice"
SET "issuedAt" = "issueDate",
    "clientNameSnapshot" = COALESCE(
        (SELECT "name" FROM "Company" WHERE "Company"."id" = "Invoice"."companyId"),
        (SELECT TRIM("firstName" || ' ' || COALESCE("lastName", ''))
         FROM "Contact" WHERE "Contact"."id" = "Invoice"."contactId")
    ),
    "clientEmailSnapshot" = COALESCE(
        (SELECT "email" FROM "Company" WHERE "Company"."id" = "Invoice"."companyId"),
        (SELECT "email" FROM "Contact" WHERE "Contact"."id" = "Invoice"."contactId")
    ),
    "clientAddressSnapshot" = (
        SELECT "address" FROM "Company" WHERE "Company"."id" = "Invoice"."companyId"
    )
WHERE "status" <> 'DRAFT';
